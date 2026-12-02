/**
 * 分组执行的预取层：拿得到就用、拿不到就走老路。
 *
 * 盯的是三条静默错法：
 * ① `outputs` 没贴回对应那条 → 用户 `put_line` 的内容在某条结果里消失；
 * ② 命令级失败后回落去重发 → 已经跑过的 DML 又跑一遍（这条最贵，只用断言「抛」来守）；
 * ③ `slot-gone` 也抛 → 单条路径的「重开槽再试一次」永远走不到，用户只看到红字。
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ execScript: vi.fn() }));
vi.mock("./dbApi", () => ({ dbApi: { execScript: mocks.execScript } }));

import { clearChunk, hasBuffered, startChunk, takeBuffered } from "./dbExecPrefetch";

const row = () => ({
  kind: "update" as const, updateCount: 1, ms: 3, output: [] as string[], tx: { autoCommit: false, statements: 1, rows: 1, since: 0 },
});

afterEach(() => {
  clearChunk();
  Object.values(mocks).forEach((m) => m.mockReset());
});

const stmts = (n: number) => Array.from({ length: n }, (_, i) => ({ sql: `insert into t values (${i})`, resultId: `r${i}` }));

describe("脚本分组执行的预取", () => {
  it("按 resultId 取回结果，outputs 贴回对应那条，reconnected 逐条带上", async () => {
    mocks.execScript.mockResolvedValue({
      results: [row(), row()],
      // 第 2 条之后取到的输出（第 1 条是 DML，引擎不会为它跑 get_line）
      outputs: [[2, ["hello", "world"]]],
      executed: 2,
      reconnected: true,
    });
    startChunk("c1", "1", stmts(2), { maxRows: 500, timeoutSec: 30, onError: "stop" });

    const first = await takeBuffered("r0");
    const second = await takeBuffered("r1");
    expect(first?.output).toEqual([]);
    expect(second?.output).toEqual(["hello", "world"]);
    expect(first?.reconnected).toBe(true);
    // 同一批只发一次命令
    expect(mocks.execScript).toHaveBeenCalledTimes(1);
    expect(mocks.execScript.mock.calls[0][1]).toHaveLength(2);
  });

  it("不在这一批里的 id 直接当「没预取到」，不抛也不等", async () => {
    mocks.execScript.mockResolvedValue({ results: [row()], outputs: [], executed: 1 });
    startChunk("c1", null, stmts(1), { maxRows: 500, timeoutSec: 30, onError: "stop" });

    expect(await takeBuffered("别的结果")).toBeUndefined();
    expect(await takeBuffered("r0")).toBeTruthy();
  });

  it("命令级失败：这一批的每条都抛同一个错，不回落重发", async () => {
    mocks.execScript.mockRejectedValue("session-lost|数据库会话已断开");
    startChunk("c1", null, stmts(2), { maxRows: 500, timeoutSec: 30, onError: "stop" });

    await expect(takeBuffered("r0")).rejects.toBe("session-lost|数据库会话已断开");
    await expect(takeBuffered("r1")).rejects.toBe("session-lost|数据库会话已断开");
  });

  it("slot-gone 不算失败：交回单条路径去重开槽", async () => {
    mocks.execScript.mockRejectedValue("slot-gone|会话已被回收");
    startChunk("c1", "1", stmts(2), { maxRows: 500, timeoutSec: 30, onError: "stop" });

    expect(await takeBuffered("r0")).toBeUndefined();
    expect(await takeBuffered("r1")).toBeUndefined();
  });

  it("清掉之后什么都不认（别让下一趟脚本捡到上一趟的结果）", async () => {
    mocks.execScript.mockResolvedValue({ results: [row()], outputs: [], executed: 1 });
    startChunk("c1", null, stmts(1), { maxRows: 500, timeoutSec: 30, onError: "stop" });
    clearChunk();
    expect(await takeBuffered("r0")).toBeUndefined();
  });

  it("批内单条失败按「单条执行失败」的形态抛回，绝不当成功结果给 execOne", async () => {
    // 引擎把单条失败作为结果对象带回（不是命令级 reject）。若原样交给 execOne，
    // 它没有 error 分支：会走 `kind:"update"` 写成成功，甚至因缺 tx 抛 TypeError。
    mocks.execScript.mockResolvedValue({
      results: [row(), { kind: "error", errorCode: "sql", error: "ORA-00942: 表或视图不存在", output: [], ms: 0 }],
      // 失败那条之后也取到了输出：错误结果没有 output 字段时合并不能炸
      outputs: [[2, ["tail-line"]]],
      executed: 2,
    });
    startChunk("c1", null, stmts(2), { maxRows: 500, timeoutSec: 30, onError: "stop" });

    expect(await takeBuffered("r0")).toBeTruthy();
    await expect(takeBuffered("r1")).rejects.toThrow("sql|ORA-00942: 表或视图不存在");
  });

  it("结构化错误（AppError 经 toIpcError 包成 Error）也能按 code 判 slot-gone", async () => {
    // 后端改返 Result<T, AppError> 之后，reject 的不再是裸字符串：
    // message 仍是 `code|message`（detail 原样），且多出 code / class 两个字段。
    const e = Object.assign(new Error("slot-gone|会话已被回收"), {
      code: "db.scriptBatch", class: "unavailable", name: "IpcError",
    });
    mocks.execScript.mockRejectedValue(e);
    startChunk("c1", "1", stmts(2), { maxRows: 500, timeoutSec: 30, onError: "stop" });

    expect(await takeBuffered("r0")).toBeUndefined();
    expect(await takeBuffered("r1")).toBeUndefined();
  });

  it("停止时 hasBuffered 只认引擎已经跑完的那几条", async () => {
    // 16 条一批在引擎里跑，用户点停止时可能已经有 2 条落地。
    // 这两条的数据库效果已经发生，回执必须继续消费它们，不能当没执行。
    mocks.execScript.mockResolvedValue({ results: [row(), row()], outputs: [], executed: 2 });
    startChunk("c1", null, stmts(3), { maxRows: 500, timeoutSec: 30, onError: "stop" });
    await takeBuffered("r0");
    expect(hasBuffered("r1")).toBe(true);
    expect(hasBuffered("r2")).toBe(false);
    expect(hasBuffered("别的结果")).toBe(false);
    clearChunk();
    expect(hasBuffered("r1")).toBe(false);
  });

});
