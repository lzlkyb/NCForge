// @vitest-environment jsdom
/**
 * 写回开始就该锁页面，不能等生产库确认框关掉。
 *
 * 确认框可能挂着几十秒。这期间若还能改格子，新改动不在这次 `changes` 快照里，
 * 写回成功后的 `load()` 会把它静默清掉——用户以为改上了，其实没了。
 * 用例守的是「`setSaving(true)` 早于确认结果」这个顺序。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { __resetTxEpochForTest, bumpTxEpoch } from "../lib/dbTxEpoch";

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  execBound: vi.fn(),
  begin: vi.fn(),
  targetIssue: vi.fn(),
  runtime: { tx: undefined as { autoCommit: boolean } | undefined },
}));

vi.mock("../components/ui/toast", () => ({ toast: vi.fn() }));
vi.mock("../lib/db", () => ({
  friendlyDbError: (e: unknown) => String(e),
  parseDbError: (e: unknown) => ({ code: "other", message: String(e) }),
  qualifyTable: (schema: string, table: string) => `${schema}.${table}`,
}));
vi.mock("../lib/dbApi", () => ({ dbApi: { execBound: mocks.execBound } }));
vi.mock("../lib/dbConfirm", () => ({ confirmProdWrite: mocks.confirm }));
vi.mock("../lib/dbStore", () => ({
  claimCursor: vi.fn(),
  connOf: () => ({ name: "c1", autoCommit: false }),
  rtOf: () => ({ tx: mocks.runtime.tx, info: { schema: "S" }, currentSchema: "S" }),
  setTx: vi.fn(),
  setTxNotice: vi.fn(),
}));
vi.mock("../lib/operations", () => ({
  beginOperation: mocks.begin,
  operationActive: () => false,
}));
vi.mock("../lib/dbOperations", () => ({
  dbTaskSpec: (...args: unknown[]) => ({ key: String(args[0]) }),
  dbTxKey: (connId: string | null, slot?: string | null) => `tx:${connId ?? ""}:${slot || "primary"}`,
}));
vi.mock("../lib/dbResultContext", () => ({ writeTargetIssue: mocks.targetIssue }));
vi.mock("../lib/dbOptimisticEdit", () => ({ lookupRow: vi.fn(() => ({ sql: "select 1", params: [] })) }));
vi.mock("../lib/tableRows", () => ({ missingRequired: () => [] }));

import { useTableSave } from "./useTableSave";
import type { TableTab } from "../lib/dbStore";
import type { ColumnInfo, ColumnMeta } from "../lib/dbApi";
import type { ResultExecutionContext } from "../lib/dbResultContext";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function deferred<T>() {
  let resolve!: (v: T) => void;
  const p = new Promise<T>((r) => (resolve = r));
  return { p, resolve };
}

const tab = { kind: "table", id: "t1", connId: "c1", table: "T", schema: "S" } as unknown as TableTab;

function mountSave(options: Partial<Parameters<typeof useTableSave>[0]> = {}) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root: Root = createRoot(host);
  const setSaving = vi.fn();
  const setConflict = options.setConflict ?? vi.fn();
  const load = options.load ?? vi.fn(async () => {});
  const onCommitted = options.onCommitted ?? vi.fn();
  let save!: () => Promise<void>;
  function Probe() {
    save = useTableSave({
      tab,
      page: {
        columns: [{ name: "ID", type: "NUMBER" }] as ColumnMeta[],
        rows: [[1]],
        context: { connId: "c1", source: "表页", schema: "S" } as ResultExecutionContext,
        params: [],
      },
      pk: ["ID"],
      cols: [{ name: "ID", type: "NUMBER", nullable: false }] as ColumnInfo[],
      changes: [{ kind: "update", row: 0, cells: [{ column: 0, before: 1, after: 2 }], sql: "update S.T set ID=2", params: [2] }],
      sqls: ["update S.T set ID=2"],
      drafts: { drafts: [], deleted: [], pending: 0, restoreRow: vi.fn() },
      readonly: false,
      txLost: false,
      onCommitted,
      setSaving,
      setPreview: vi.fn(),
      setConflict,
      setConflictValues: vi.fn(),
      setConnectionError: vi.fn(),
      load,
      ...options,
    });
    return null;
  }
  act(() => root.render(<Probe />));
  return { root, host, setSaving, setConflict, load, onCommitted, run: () => save() };
}

let mounted: ReturnType<typeof mountSave> | null = null;
afterEach(() => {
  act(() => mounted?.root.unmount());
  mounted?.host.remove();
  mounted = null;
  vi.clearAllMocks();
  mocks.runtime.tx = undefined;
  __resetTxEpochForTest();
});

describe("表页写回：部分失败保留草稿", () => {
  it("自动提交模式下中途失败也不自动刷新，失败与未执行项仍可重试", async () => {
    mocks.runtime.tx = { autoCommit: true };
    mocks.confirm.mockResolvedValue(true);
    mocks.begin.mockReturnValue({ id: 1, update: vi.fn(), finish: vi.fn() });
    mocks.execBound
      .mockResolvedValueOnce({ kind: "update", updateCount: 1, tx: { autoCommit: true } })
      .mockResolvedValueOnce({ kind: "update", updateCount: 0, tx: { autoCommit: true } });
    const restoreRow = vi.fn();
    mounted = mountSave({
      changes: [
        { kind: "update", row: 0, cells: [{ column: 0, before: 1, after: 2 }], sql: "update first", params: [] },
        { kind: "update", row: 1, cells: [{ column: 0, before: 2, after: 3 }], sql: "update failed", params: [] },
        { kind: "delete", row: 2, cells: [{ column: 0, before: 3, after: null }], sql: "delete unexecuted", params: [] },
      ],
      sqls: ["update first", "update failed", "delete unexecuted"],
      drafts: { drafts: [], deleted: [2], pending: 1, restoreRow },
    });
    await act(async () => { await mounted!.run(); });

    expect(mocks.execBound.mock.calls.slice(0, 2).map(([, sql]) => sql)).toEqual(["update first", "update failed"]);
    expect(mocks.execBound.mock.calls.map(([, sql]) => sql)).not.toContain("delete unexecuted");
    expect(mounted.onCommitted).toHaveBeenCalledOnce();
    expect(mounted.onCommitted).toHaveBeenCalledWith(expect.objectContaining({ sql: "update first" }));
    expect(restoreRow).not.toHaveBeenCalled();
    expect(mounted.load).not.toHaveBeenCalled();
    expect(mounted.setSaving).toHaveBeenLastCalledWith(false);
  });

  it("全部写回成功仍自动读取最新数据", async () => {
    mocks.confirm.mockResolvedValue(true);
    mocks.begin.mockReturnValue({ id: 1, update: vi.fn(), finish: vi.fn() });
    mocks.execBound.mockResolvedValue({ kind: "update", updateCount: 1, tx: { autoCommit: false } });
    mounted = mountSave();
    await act(async () => { await mounted!.run(); });
    expect(mounted.load).toHaveBeenCalledOnce();
    expect(mocks.begin.mock.calls[0][0].key).toBe("tx:c1:primary");
  });

  it("写回成功后的刷新失败不改报写回失败", async () => {
    const finish = vi.fn();
    mocks.confirm.mockResolvedValue(true);
    mocks.begin.mockReturnValue({ id: 1, update: vi.fn(), finish });
    mocks.execBound.mockResolvedValue({ kind: "update", updateCount: 1, tx: { autoCommit: false } });
    mounted = mountSave({ load: vi.fn(async () => { throw new Error("读取超时"); }) });
    await act(async () => { await mounted!.run(); });
    expect(finish).toHaveBeenCalledWith("success", "已写回 1 行");
    expect(mounted.setConflict).toHaveBeenCalledWith(expect.stringContaining("写回成功，但刷新失败"));
  });

  it("写回途中事务纪元变化时停止后续 DML，且不把当前条记为成功", async () => {
    const gate = deferred<{ kind: string; updateCount: number; tx: { autoCommit: boolean } }>();
    const finish = vi.fn();
    mocks.confirm.mockResolvedValue(true);
    mocks.begin.mockReturnValue({ id: 1, update: vi.fn(), finish });
    mocks.execBound.mockReturnValueOnce(gate.p);
    mounted = mountSave({
      changes: [
        { kind: "update", row: 0, cells: [{ column: 0, before: 1, after: 2 }], sql: "update first", params: [] },
        { kind: "update", row: 1, cells: [{ column: 0, before: 2, after: 3 }], sql: "update second", params: [] },
      ],
      sqls: ["update first", "update second"],
    });
    let running!: Promise<void>;
    act(() => { running = mounted!.run(); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(mocks.execBound).toHaveBeenCalledOnce();
    bumpTxEpoch("c1", null, "rollback");
    gate.resolve({ kind: "update", updateCount: 1, tx: { autoCommit: false } });
    await act(async () => { await running; });
    expect(mocks.execBound).toHaveBeenCalledOnce();
    expect(mounted.onCommitted).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledWith("failed", "写回中断：事务状态变化，结果待核对");
    expect(mounted.setConflict).toHaveBeenCalledWith(expect.stringContaining("重新读取核对"));
  });
});

describe("表页写回：确认期间必须已锁页面", () => {
  it("生产库确认还没回答时，saving 已经是 true", async () => {
    const gate = deferred<boolean>();
    mocks.confirm.mockReturnValue(gate.p);
    mocks.begin.mockReturnValue({ id: 1, update: vi.fn(), finish: vi.fn() });
    mounted = mountSave();
    let running!: Promise<void>;
    act(() => { running = mounted!.run(); });
    await act(async () => { await Promise.resolve(); });

    // 确认框还挂着（gate 未 resolve），页面就必须已经锁住。
    expect(mocks.confirm).toHaveBeenCalled();
    expect(mounted.setSaving).toHaveBeenCalledWith(true);
    expect(mocks.execBound).not.toHaveBeenCalled();

    gate.resolve(false);
    await act(async () => { await running; });
    // 取消确认要复位，否则页面永远停在只读。
    expect(mounted.setSaving).toHaveBeenLastCalledWith(false);
    expect(mocks.execBound).not.toHaveBeenCalled();
  });

  it("确认期间执行目标变化，关闭确认框后不写入任何行", async () => {
    const gate = deferred<boolean>();
    const finish = vi.fn();
    mocks.confirm.mockReturnValue(gate.p);
    mocks.begin.mockReturnValue({ id: 1, update: vi.fn(), finish });
    mocks.targetIssue.mockReturnValueOnce(null).mockReturnValueOnce("连接环境已变化");
    mounted = mountSave();
    let running!: Promise<void>;
    act(() => { running = mounted!.run(); });
    gate.resolve(true);
    await act(async () => { await running; });
    expect(mocks.execBound).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledWith("cancelled", "写回目标已变化，未执行写入");
    expect(mounted.setSaving).toHaveBeenLastCalledWith(false);
  });
});
