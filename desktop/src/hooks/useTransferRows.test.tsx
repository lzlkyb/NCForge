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
  progress: null as ((p: { rows: number; transferId?: number; failed?: boolean }) => void) | null,
  confirm: vi.fn(), listenFails: false, epoch: 1, endpoint: "original",
}));
vi.mock("../lib/dbApi", () => ({ dbApi: {
  transferPlan: mocks.transferPlan,
  transferRows: mocks.transferRows,
  cancelTransferRows: mocks.cancelTransferRows,
} }));
vi.mock("../lib/dbStore", () => ({
  rtOf: () => ({ currentSchema: "DST" }),
  connOf: () => ({ name: "target", url: mocks.endpoint }),
}));
vi.mock("../lib/dbConfirm", () => ({ ask: vi.fn(async () => true), confirmProdWrite: mocks.confirm }));
vi.mock("../lib/workspaceEpoch", () => ({ workspaceEpoch: () => mocks.epoch }));
vi.mock("../lib/operations", () => ({
  beginOperation: mocks.begin,
  cancelOperation: vi.fn(async () => { try { await mocks.spec?.cancel?.(); } catch { /* 与真实操作中心一致：失败回执留在任务上 */ } }),
}));
vi.mock("../lib/dbOperations", () => ({ dbTaskSpec: () => ({ key: "move" }) }));
vi.mock("../lib/tauri", () => ({ listen: vi.fn(async (_event: string, fn: typeof mocks.progress) => { if (mocks.listenFails) throw new Error("unavailable"); mocks.progress = fn; return () => { mocks.progress = null; }; }) }));
vi.mock("../lib/db", () => ({ friendlyDbError: (e: unknown) => String(e) }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let api!: ReturnType<typeof useTransferRows>;
let scope = 0;
function Probe() {
  api = useTransferRows({ connId: "src", table: "SOURCE", leftOwner: "SRC", tabId: "test-" + scope });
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
  scope++;
  vi.clearAllMocks();
  mocks.spec = null;
  mocks.progress = null;
  mocks.confirm.mockReset().mockResolvedValue(true);
  mocks.listenFails = false; mocks.epoch = 1; mocks.endpoint = "original";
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

it("关闭再打开接回同一搬运，不会重复写入且保留停止后的回执", async () => {
  mocks.transferPlan.mockResolvedValue(plan("ok"));
  const pending = deferred<TransferRowsOut>();
  mocks.transferRows.mockReturnValueOnce(pending.promise);
  await act(async () => root.render(<Probe />));
  await act(async () => api.patch({ owner: "DST", other: "TARGET" }));
  await act(async () => api.loadPlan());
  let running!: Promise<void>;
  await act(async () => { running = api.start(); await Promise.resolve(); });
  await act(async () => root.render(null));
  await act(async () => root.render(<Probe />));
  expect(api.run.busy).not.toBeNull();
  expect(api.form.other).toBe("TARGET");
  await act(async () => api.start());
  expect(mocks.transferRows).toHaveBeenCalledTimes(1);
  const stopped = { ...out(400), batches: 2, canceled: true };
  await act(async () => { pending.resolve(stopped); await running; });
  expect(api.run.out).toEqual(stopped);
  expect(mocks.finish).toHaveBeenCalledWith("partial", expect.stringContaining("400"));
});

it("批次进度按实例累计已提交行数，失败批与其他实例不能冒充已写回", async () => {
  mocks.transferPlan.mockResolvedValue(plan("ok"));
  const pending = deferred<TransferRowsOut>();
  mocks.transferRows.mockReturnValueOnce(pending.promise);
  await act(async () => root.render(<Probe />));
  await act(async () => api.patch({ owner: "DST", other: "TARGET" }));
  await act(async () => api.loadPlan());
  let running!: Promise<void>;
  await act(async () => { running = api.start(); await Promise.resolve(); });
  const id = mocks.transferRows.mock.calls[0][0].transferId;
  await act(async () => {
    mocks.progress?.({ rows: 200, transferId: id });
    mocks.progress?.({ rows: 200, transferId: id });
    mocks.progress?.({ rows: 50, transferId: id, failed: true });
    mocks.progress?.({ rows: 900, transferId: id + 1 });
    mocks.progress?.({ rows: 900 });
  });
  expect(api.run.busy?.rows).toBe(400);
  await act(async () => root.render(null));
  await act(async () => mocks.progress?.({ rows: 100, transferId: id }));
  await act(async () => root.render(<Probe />));
  expect(api.run.busy?.rows).toBe(500);
  await act(async () => { pending.resolve(out(500)); await running; });
  expect(mocks.progress).toBeNull();
});

it("确认阶段关闭窗口，晚通过的确认不能启动写入", async () => {
  mocks.transferPlan.mockResolvedValue(plan("ok"));
  const confirmation = deferred<boolean>(); mocks.confirm.mockReturnValueOnce(confirmation.promise);
  await act(async () => root.render(<Probe />));
  await act(async () => api.patch({ owner: "DST", other: "TARGET" }));
  await act(async () => api.loadPlan());
  let running!: Promise<void>;
  await act(async () => { running = api.start(); });
  expect(api.run.preparing).toBe(true);
  await act(async () => root.render(null));
  await act(async () => { confirmation.resolve(true); await running; });
  expect(mocks.transferRows).not.toHaveBeenCalled();
  expect(mocks.begin).not.toHaveBeenCalled();
  await act(async () => root.render(<Probe />));
  expect(api.run.preparing).toBe(false);
});

it.each(["workspace", "connection"])("确认期间切换 %s 后不会写入原目标", async change => {
  mocks.transferPlan.mockResolvedValue(plan("ok"));
  const confirmation = deferred<boolean>(); mocks.confirm.mockReturnValueOnce(confirmation.promise);
  await act(async () => root.render(<Probe />));
  await act(async () => api.patch({ owner: "DST", other: "TARGET" }));
  await act(async () => api.loadPlan());
  let running!: Promise<void>;
  await act(async () => { running = api.start(); });
  if (change === "workspace") mocks.epoch++; else mocks.endpoint = "new-target";
  await act(async () => { confirmation.resolve(true); await running; });
  expect(mocks.transferRows).not.toHaveBeenCalled();
  expect(mocks.begin).not.toHaveBeenCalled();
});

it("进度监听不可用时明确标为未知，最终以后端回执核对", async () => {
  mocks.transferPlan.mockResolvedValue(plan("ok")); mocks.listenFails = true;
  const pending = deferred<TransferRowsOut>(); mocks.transferRows.mockReturnValueOnce(pending.promise);
  await act(async () => root.render(<Probe />));
  await act(async () => api.patch({ owner: "DST", other: "TARGET" }));
  await act(async () => api.loadPlan());
  let running!: Promise<void>;
  await act(async () => { running = api.start(); await Promise.resolve(); });
  expect(api.run.busy?.progressKnown).toBe(false);
  await act(async () => { pending.resolve(out(123)); await running; });
  expect(api.run.out?.copied).toBe(123);
});

it("连点开始只发一次写入；目标和确认信息使用同一份快照", async () => {
  mocks.transferPlan.mockResolvedValue(plan("ok"));
  const pending = deferred<TransferRowsOut>();
  mocks.transferRows.mockReturnValueOnce(pending.promise);
  await act(async () => root.render(<Probe />));
  await act(async () => api.patch({ owner: "DST", other: "TARGET" }));
  await act(async () => api.loadPlan());
  let first!: Promise<void>, second!: Promise<void>;
  await act(async () => { first = api.start(); second = api.start(); await Promise.resolve(); });
  expect(mocks.transferRows).toHaveBeenCalledTimes(1);
  await act(async () => { pending.resolve(out(1)); await Promise.all([first, second]); });
});
