// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TransferPlan, TransferRowsOut } from "../lib/transferPlan";
import { useTransferRows } from "./useTransferRows";

const mocks = vi.hoisted(() => ({
  transferPlan: vi.fn(),
  transferRows: vi.fn(),
  cancelTransferRows: vi.fn(),
  begin: vi.fn(),
  finish: vi.fn(),
  spec: null as { cancel?: () => Promise<void> } | null,
}));
vi.mock("../lib/dbApi", () => ({ dbApi: {
  transferPlan: mocks.transferPlan,
  transferRows: mocks.transferRows,
  cancelTransferRows: mocks.cancelTransferRows,
} }));
vi.mock("../lib/dbStore", () => ({
  rtOf: () => ({ currentSchema: "DST" }),
  connOf: () => ({ name: "target" }),
}));
vi.mock("../lib/dbConfirm", () => ({ ask: vi.fn(async () => true), confirmProdWrite: vi.fn(async () => true) }));
vi.mock("../lib/operations", () => ({
  beginOperation: mocks.begin,
  cancelOperation: vi.fn(async () => { try { await mocks.spec?.cancel?.(); } catch { /* 与真实操作中心一致：失败回执留在任务上 */ } }),
}));
vi.mock("../lib/dbOperations", () => ({ dbTaskSpec: () => ({ key: "move" }) }));
vi.mock("../lib/tauri", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("../lib/db", () => ({ friendlyDbError: (e: unknown) => String(e) }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let api!: ReturnType<typeof useTransferRows>;
function Probe() {
  api = useTransferRows({ connId: "src", table: "SOURCE", leftOwner: "SRC" });
  return null;
}
const plan = (name: string): TransferPlan => ({ pairs: [{ from: name, to: "ID", ty: "NUMBER" }], skipped: [], extra: [], lobs: [] });
const out = (copied: number): TransferRowsOut => ({ copied, batches: 1, cleared: false, canceled: false, ms: 1 });
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.spec = null;
  mocks.begin.mockImplementation((spec: { cancel?: () => Promise<void> }) => {
    mocks.spec = spec;
    return { id: "task", finish: mocks.finish };
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("loadPlan 只接受最新 from/to scope 的回复", async () => {
  const first = deferred<TransferPlan>();
  const second = deferred<TransferPlan>();
  mocks.transferPlan.mockImplementation((_from: unknown, to: { table: string }) => to.table === "T1" ? first.promise : second.promise);
  await act(async () => root.render(<Probe />));
  await act(async () => api.patch({ owner: "A", other: "T1" }));
  let p1!: Promise<void>;
  await act(async () => { p1 = api.loadPlan(); });
  await act(async () => api.patch({ owner: "B", other: "T2" }));
  let p2!: Promise<void>;
  await act(async () => { p2 = api.loadPlan(); });

  await act(async () => { second.resolve(plan("new")); await p2; });
  expect(api.form.plan).toEqual(plan("new"));
  await act(async () => { first.resolve(plan("old")); await p1; });
  expect(api.form.plan).toEqual(plan("new"));
});

it("停止请求失败后恢复停止按钮，并说明搬运仍在继续", async () => {
  mocks.transferPlan.mockResolvedValue(plan("ok"));
  const pending = deferred<TransferRowsOut>();
  mocks.transferRows.mockReturnValueOnce(pending.promise);
  mocks.cancelTransferRows.mockRejectedValueOnce(new Error("stop unavailable"));
  await act(async () => root.render(<Probe />));
  await act(async () => api.patch({ owner: "DST", other: "TARGET" }));
  await act(async () => api.loadPlan());
  let running!: Promise<void>;
  await act(async () => { running = api.start(); await Promise.resolve(); });
  expect(api.run.busy?.canceling).toBe(false);

  await act(async () => { api.stop(); await Promise.resolve(); await Promise.resolve(); });
  expect(api.run.busy?.canceling).toBe(false);
  expect(api.run.err).toContain("停止失败");

  await act(async () => { pending.resolve(out(1)); await running; });
  expect(api.run.busy).toBeNull();
  expect(api.run.err).toBeNull();
});

it("后端拒绝停止登记时，取消操作必须失败而不是伪装成功", async () => {
  mocks.transferPlan.mockResolvedValue(plan("ok"));
  const pending = deferred<TransferRowsOut>();
  mocks.transferRows.mockReturnValueOnce(pending.promise);
  mocks.cancelTransferRows.mockResolvedValueOnce(false);
  await act(async () => root.render(<Probe />));
  await act(async () => api.patch({ owner: "DST", other: "TARGET" }));
  await act(async () => api.loadPlan());
  let running!: Promise<void>;
  await act(async () => { running = api.start(); await Promise.resolve(); });

  await act(async () => {
    await expect(mocks.spec?.cancel?.()).rejects.toThrow("尚未登记或已经结束");
  });
  expect(api.run.busy?.canceling).toBe(false);
  expect(api.run.err).toContain("核对搬运结果");

  await act(async () => { pending.resolve(out(1)); await running; });
});

it("成功后仍可再搬一次，下一次开始会清掉旧结果", async () => {
  mocks.transferPlan.mockResolvedValue(plan("ok"));
  mocks.transferRows.mockResolvedValueOnce(out(1));
  await act(async () => root.render(<Probe />));
  await act(async () => api.patch({ owner: "DST", other: "TARGET" }));
  await act(async () => api.loadPlan());
  expect(api.ready).toBe(true);

  await act(async () => api.start());
  expect(api.run.out).toEqual(out(1));
  expect(api.ready).toBe(true);

  const second = deferred<TransferRowsOut>();
  mocks.transferRows.mockReturnValueOnce(second.promise);
  let run!: Promise<void>;
  await act(async () => { run = api.start(); await Promise.resolve(); });
  expect(mocks.transferRows).toHaveBeenCalledTimes(2);
  expect(api.run.out).toBeNull();
  await act(async () => { second.resolve(out(2)); await run; });
  expect(api.run.out).toEqual(out(2));
});
