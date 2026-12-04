// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import { transferRowsSession } from "../lib/transferRowsSession";
import { useStructDiff } from "./useStructDiff";
const h = vi.hoisted(() => ({ targetUrl: "first-db", epoch: 9000, plan: vi.fn(), transfer: vi.fn(), diff: vi.fn(), finish: vi.fn() }));
vi.mock("../lib/dbApi", () => ({ dbApi: { transferPlan: h.plan, transferRows: h.transfer, structDiff: h.diff } }));
vi.mock("../lib/dbStore", () => ({ connOf: (id: string) => ({ id, url: id === "dst" ? h.targetUrl : "source-db", user: "NC", name: id }), rtOf: () => ({ currentSchema: "DST" }) }));
vi.mock("../lib/db", () => ({ friendlyDbError: String }));
vi.mock("../lib/dbConfirm", () => ({ ask: vi.fn(async () => true), confirmProdWrite: vi.fn(async () => true) }));
vi.mock("../lib/workspaceEpoch", () => ({ workspaceEpoch: () => h.epoch }));
vi.mock("../lib/dbOperations", () => ({ dbTaskSpec: (key: string) => ({ key }) }));
vi.mock("../lib/operations", () => ({ beginOperation: vi.fn(() => ({ id: 9000, finish: h.finish })), cancelOperation: vi.fn() }));
vi.mock("../lib/tauri", () => ({ listen: vi.fn(async () => () => {}) }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const opts = { connId: "src", table: "SOURCE", leftOwner: "SRC", tabId: "review-tab" };
const plan = { pairs: [{ from: "ID", to: "ID", ty: "NUMBER" }], skipped: [], extra: [], lobs: [] };
beforeEach(() => {
  vi.clearAllMocks(); h.epoch++; h.targetUrl = "first-db";
  h.plan.mockResolvedValue(plan);
  h.transfer.mockResolvedValue({ copied: 1, batches: 1, cleared: false, canceled: false, ms: 1 });
});

it("control: an unchanged target keeps its validated transfer mapping", async () => {
  const session = transferRowsSession(opts), unsubscribe = session.subscribe(() => {});
  session.pick("dst"); session.patch({ other: "TARGET" }); await session.loadPlan();
  unsubscribe();
  expect(transferRowsSession(opts).ready()).toBe(true);
});

it("review: changing a retained target connection must invalidate the mapping before writes", async () => {
  const session = transferRowsSession(opts), unsubscribe = session.subscribe(() => {});
  session.pick("dst"); session.patch({ other: "TARGET" }); await session.loadPlan();
  expect(session.ready()).toBe(true); unsubscribe();
  h.targetUrl = "different-db";
  const reopened = transferRowsSession(opts);
  expect(reopened.snapshot().form.plan).toBeNull();
  expect(reopened.ready()).toBe(false);
  await reopened.start();
  expect(h.transfer).not.toHaveBeenCalled();
  await reopened.loadPlan();
  expect(reopened.ready()).toBe(true);
  await reopened.start();
  expect(h.transfer).toHaveBeenCalledOnce();
});

it("changing a target while its mapping is loading discards the late mapping", async () => {
  let resolve!: (value: typeof plan) => void;
  h.plan.mockReturnValue(new Promise<typeof plan>(done => { resolve = done; }));
  const session = transferRowsSession(opts);
  session.pick("dst"); session.patch({ other: "TARGET" });
  const pending = session.loadPlan();
  h.targetUrl = "different-db"; resolve(plan); await pending;
  expect(session.snapshot().form.plan).toBeNull();
  expect(session.snapshot().run.planning).toBe(false);
  await session.start();
  expect(h.transfer).not.toHaveBeenCalled();
});

it("review: changing a retained comparison target must not expose old DDL as current", async () => {
  const root = createRoot(document.createElement("div"));
  let api!: ReturnType<typeof useStructDiff>;
  function Probe() { api = useStructDiff(opts); return null; }
  try {
    h.diff.mockResolvedValue({ ddl: ["alter table OLD_TARGET add OLD_COL number"] });
    await act(async () => root.render(<Probe />));
    await act(async () => api.pick("dst"));
    await act(async () => api.run());
    await act(async () => root.render(null));
    h.targetUrl = "different-db";
    await act(async () => root.render(<Probe />));
    expect(api.res).toBeNull();
  } finally { await act(async () => root.unmount()); }
});

it("changing a target during comparison does not publish late DDL", async () => {
  const root = createRoot(document.createElement("div"));
  let api!: ReturnType<typeof useStructDiff>;
  let resolve!: (value: { ddl: string[] }) => void;
  h.diff.mockReturnValue(new Promise<{ ddl: string[] }>(done => { resolve = done; }));
  function Probe() { api = useStructDiff(opts); return null; }
  try {
    await act(async () => root.render(<Probe />));
    await act(async () => api.pick("dst"));
    let pending!: Promise<void>;
    await act(async () => { pending = api.run(); });
    h.targetUrl = "different-db";
    await act(async () => { resolve({ ddl: ["OLD_DDL"] }); await pending; });
    expect(api.res).toBeNull();
    expect(api.err).toContain("连接目标已变化");
    expect(api.busy).toBe(false);
  } finally { await act(async () => root.unmount()); }
});
