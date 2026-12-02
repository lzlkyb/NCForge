/**
 * 「脚本执行设置」真的落到执行循环里：跳过并继续、每 N 条提交、结果出不出回执。
 *
 * 为什么单测这一层：设置存在 `localStorage`，读它的人在 `runStatements` 里，中间隔着
 * 一整条 UI。断了不会报错——界面照常显示「已记住」，跑起来却还是出错即停 / 一次都不提交 /
 * 页签照样铺满。所以这里不测界面，只测「记住的策略有没有进循环」。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  tab: {
    id: "t", kind: "sql", title: "SQL 1", connId: "c", slot: "7",
    run: undefined as unknown, results: [] as unknown[], batch: undefined as unknown,
  },
  ensure: vi.fn(), exec: vi.fn(), cancel: vi.fn(), activate: vi.fn(), patch: vi.fn(),
  newResultId: (() => { let n = 0; return () => "res" + (n++); })(),
}));

const store: Record<string, string> = {};
vi.stubGlobal("localStorage", {
  getItem: (k: string) => store[k] ?? null,
  setItem: (k: string, v: string) => { store[k] = v; },
  removeItem: (k: string) => { delete store[k]; },
  clear: () => { for (const k of Object.keys(store)) delete store[k]; },
});

vi.mock("./dbApi", async (importOriginal) => ({ ...await importOriginal<typeof import("./dbApi")>(), dbApi: { cancel: mocks.cancel, execScript: vi.fn() } }));
// 这份用例只验「策略有没有进循环」，预取层整份隔离：真实的 startChunk 会去调
// 上面那个没有 execScript 的 dbApi mock，与本文件要测的事无关。
vi.mock("./dbExecPrefetch", () => ({ startChunk: vi.fn(), clearChunk: vi.fn(), hasBuffered: () => false, takeBuffered: vi.fn() }));
vi.mock("./dbStore", () => ({
  tabOf: () => mocks.tab, activateTab: mocks.activate, sqlTabOf: () => mocks.tab,
  isRunning: (t: { run?: unknown } | null | undefined) => !!t?.run,
  connOf: () => ({ name: "测试连接", env: "test", source: "manual", url: "jdbc:test", user: "NC", engine: "java", propDs: null }),
  rtOf: () => ({ currentSchema: "SCHEMA_A" }),
  patchTab: (_id: string, patch: Record<string, unknown>) => { Object.assign(mocks.tab, patch); mocks.patch(patch); },
  execOne: mocks.exec, newResultId: mocks.newResultId, setTxNotice: vi.fn(), appendOutput: vi.fn(), loadMeta: vi.fn(),
  dropDdl: vi.fn(),
}));
vi.mock("./dbConfirm", () => ({ ensureConnected: mocks.ensure, confirmProdWrite: vi.fn(async () => true), ask: vi.fn(async () => true) }));
vi.mock("./sqlModels", () => ({ disposeSqlModel: vi.fn() }));
vi.mock("../components/ui/toast", () => ({ toast: vi.fn() }));

import { runStatements } from "./dbActions";
import { loadScriptPolicy } from "./scriptRunOptions";

const row = { id: "r", kind: "rows", rows: [], columns: [], hasMore: false, ms: 1, updateCount: -1, index: 1, sql: "x" };
const failed = { ...row, id: "e", kind: "error", error: "ORA-00942: table or view does not exist" };

/** 按连接记住的策略（`loadScriptPolicy` 读的那张表）。 */
const remember = (policy: Record<string, unknown>) =>
  localStorage.setItem("ncforge.scriptPolicy.v1", JSON.stringify({ c: policy }));

/** 实际发给数据库的 SQL 序列（`commit` / `savepoint` 也会进来，正好用来验证提交点）。 */
const sent = () => mocks.exec.mock.calls.map((call) => String(call[1]));

beforeEach(() => {
  localStorage.clear();
  Object.assign(mocks.tab, { run: undefined, connId: "c", slot: "7", results: [], batch: undefined });
  mocks.ensure.mockReset().mockResolvedValue(true);
  mocks.exec.mockReset();
  mocks.patch.mockClear();
  mocks.exec.mockImplementation(async (_tab: string, sql: string) => ({ ...row, id: sql, sql }));
});

describe("脚本执行策略落到循环里", () => {
  it("记住「跳过并继续」后，中间一条失败也不停", async () => {
    remember({ onError: "ignore" });
    mocks.exec
      .mockResolvedValueOnce({ ...row, id: "r1", sql: "select 1 from dual" })
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce({ ...row, id: "r3", sql: "select 3 from dual" });

    const out = await runStatements("t", [
      { text: "select 1 from dual", startLine: 1 },
      { text: "insert into a values (1)", startLine: 2 },
      { text: "select 3 from dual", startLine: 3 },
    ]);

    expect(sent()).toEqual(["select 1 from dual", "insert into a values (1)", "select 3 from dual"]);
    expect(out.failures).toHaveLength(1);
    expect(out.done).toBe(3);
  });

  it("记住「停止」时，失败那条之后就收手（默认值不能被悄悄放宽）", async () => {
    mocks.exec
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce({ ...row, id: "r2", sql: "select 2 from dual" });

    const out = await runStatements("t", [
      { text: "insert into a values (1)", startLine: 1 },
      { text: "select 2 from dual", startLine: 2 },
    ]);

    expect(sent()).toHaveLength(1);
    expect(out.done).toBe(1);
  });

  it("记住「每 2 条提交」后，第 2、4 条之后各发一次 commit", async () => {
    remember({ commitEvery: 2 });
    mocks.exec.mockImplementation(async (_tab: string, sql: string) => ({ ...row, id: sql, sql, kind: "update", updateCount: 1 }));

    await runStatements("t", [1, 2, 3, 4].map((n) => ({ text: `insert into t values (${n})`, startLine: n })));

    expect(sent()).toEqual([
      "insert into t values (1)", "insert into t values (2)", "commit",
      "insert into t values (3)", "insert into t values (4)", "commit",
    ]);
  });

  it("「回滚到脚本开始」先建保存点，失败后回滚到它并记下撤掉几条", async () => {
    remember({ onError: "rollback" });
    mocks.exec
      .mockResolvedValueOnce({ ...row, id: "sp", kind: "update", updateCount: -1, sql: "savepoint NC_SCRIPT_1" })
      .mockResolvedValueOnce({ ...row, id: "u1", kind: "update", updateCount: 1, sql: "update t set v = 1" })
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce({ ...row, id: "rb", kind: "update", updateCount: -1, sql: "rollback to savepoint" });

    const out = await runStatements("t", [
      { text: "update t set v = 1", startLine: 1 },
      { text: "insert into a values (1)", startLine: 2 },
    ]);

    expect(sent()[0]).toMatch(/^savepoint NC_SCRIPT_/);
    const last = sent()[sent().length - 1];
    expect(last).toMatch(/^rollback to savepoint NC_SCRIPT_/);
    expect(out.rolledBack).toBe(1);
  });

  it("结果形态跟着设置走：12 条默认出回执，选「每条一个」就不出", async () => {
    const stmts = Array.from({ length: 12 }, (_, i) => ({ text: `insert into t values (${i})`, startLine: i + 1 }));
    mocks.exec.mockImplementation(async (_tab: string, sql: string) => ({ ...row, id: sql, sql, kind: "update", updateCount: 1 }));

    await runStatements("t", stmts);
    expect((mocks.tab.batch as { script?: unknown })?.script).toBeTruthy();

    Object.assign(mocks.tab, { run: undefined, results: [], batch: undefined });
    remember({ result: "each" });
    expect(loadScriptPolicy("c").result).toBe("each");
    await runStatements("t", stmts);
    expect((mocks.tab.batch as { script?: unknown })?.script).toBeUndefined();
  });
});
