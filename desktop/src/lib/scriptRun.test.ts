import { describe, expect, it } from "vitest";
import type { ResultEntry, SqlBatch } from "./dbStore";
import {
  SCRIPT_CHUNK, SCRIPT_RESULT_KEEP, SCRIPT_TAB_LIMIT, detailSteps, failuresOf, foldedResults,
  isScriptRun, msText, pendingTabs, planChunks, rateText, rollbackScope, scriptTabResults,
  summarize, needsReceipt,
} from "./scriptRun";

/** 造一批语句：5000 条脚本在真实场景里是几十万字符，这里只要条数对得上。 */
function batchOf(count: number, opts: { script?: boolean; failed?: number[]; slow?: number[] } = {}): SqlBatch {
  const statements = Array.from({ length: count }, (_, i) => ({
    index: i + 1,
    sql: i % 7 === 0 ? `alter table T${i} add (C number)` : `update T set C = ${i} where id = ${i}`,
    startLine: i + 1,
  }));
  const failed = new Set(opts.failed ?? []);
  const slow = new Set(opts.slow ?? []);
  if (!opts.script) return { id: 1, statements, completed: count, activeIndex: null, status: "done" };
  const steps = statements.map((s) => ({
    index: s.index,
    ms: slow.has(s.index) ? 900 : 5,
    ok: !failed.has(s.index),
    ...(failed.has(s.index) ? { error: `ORA-00904: 第 ${s.index} 条失败` } : {}),
  }));
  return {
    id: 1, statements, completed: count, activeIndex: null, status: "done",
    script: { onError: "ignore", commitEvery: 0, startedAt: 1000, endedAt: 6000, ok: count - steps.filter(s => !s.ok).length, failed: steps.filter(s => !s.ok).length, steps },
  };
}

const row = (id: string, index: number): ResultEntry => ({
  id, index, kind: "rows", sql: "select 1 from dual", startLine: index, columns: [], rows: [], hasMore: false, updateCount: -1, ms: 3,
});

describe("脚本回执的接管口径", () => {
  it("阈值：10 条及以下维持现状，11 条起出回执", () => {
    expect(SCRIPT_TAB_LIMIT).toBe(10);
    expect(needsReceipt(10)).toBe(false);
    expect(needsReceipt(11)).toBe(true);
    // 用户显式选「每条一个」时，再多也不接管
    expect(needsReceipt(5000, "each")).toBe(false);
  });

  /**
   * 🔴 P0 的核心判据：结果项数不随语句数增长。
   *
   * 以前 `ResultPanel` 把 `batch.statements` 里所有未执行语句都做成一个待执行页签，
   * 2000 条脚本 = 1999 个 `<button>`，每条进度再重绘一遍（实测 76 秒纯渲染）。
   */
  it("脚本模式下不再为未执行语句铺页签", () => {
    // 跑到一半：还剩 4,900 条没执行——改造前这里会铺 4,900 个待执行页签
    const batch: SqlBatch = { ...batchOf(5000, { script: true }), completed: 100, activeIndex: 101, status: "running" };
    expect(isScriptRun(batch)).toBe(true);
    expect(pendingTabs(batch, false)).toEqual([]);
    // 小脚本仍然铺：待执行页签能看出「跑到第几条」，那是 ≤10 条时的有用信息
    const small: SqlBatch = { id: 2, statements: batchOf(3).statements, completed: 1, activeIndex: 2, status: "running" };
    expect(pendingTabs(small, true).length).toBe(2);
  });

  it("脚本里查询结果的页签数封顶，其余折叠", () => {
    const results = Array.from({ length: 40 }, (_, i) => row(`r${i}`, i + 1));
    expect(scriptTabResults(results).length).toBe(SCRIPT_RESULT_KEEP);
    expect(foldedResults(results).length).toBe(40 - SCRIPT_RESULT_KEEP);
    // 少于上限时不多也不少
    expect(scriptTabResults(results.slice(0, 2)).length).toBe(2);
  });

  it("汇总：成功、失败、跳过、速率都跟着账本走", () => {
    const s = summarize(batchOf(5000, { script: true, failed: [1203, 2847] }));
    expect(s.total).toBe(5000);
    expect(s.done).toBe(5000);
    expect(s.failed).toBe(2);
    expect(s.ok).toBe(4998);
    expect(s.skipped).toBe(0);
    expect(s.ms).toBe(5000);
    expect(s.rate).toBeCloseTo(1000, 0);
    // 跑一半就停了：跳过的条数必须显式算出来，不能算成成功
    const stopped = summarize({ ...batchOf(5000, { script: true }), completed: 2847 });
    expect(stopped.skipped).toBe(2153);
    expect(stopped.done).toBe(2847);
  });

  it("失败表从账本取，行号回到脚本原文", () => {
    const rows = failuresOf(batchOf(50, { script: true, failed: [3, 9] }));
    expect(rows.map(r => r.index)).toEqual([3, 9]);
    expect(rows[0].line).toBe(3);
    expect(rows[0].text).toContain("update T");
    expect(rows[0].error).toContain("ORA-00904");
  });

  it("明细默认只列失败与慢语句，切「全部」才是全量", () => {
    const batch = batchOf(500, { script: true, failed: [7], slow: [12] });
    expect(detailSteps(batch, "abnormal").map(s => s.index)).toEqual([7, 12]);
    expect(detailSteps(batch, "all").length).toBe(500);
  });

  it("回滚范围：DDL 撤不回来，必须单独数出来", () => {
    // 每 7 条一个 alter table（i % 7 === 0），50 条里 1,8,15,22,29,36,43,50 共 8 条 DDL
    const scope = rollbackScope(batchOf(50, { script: true }), 2);
    expect(scope.ddl).toBe(8);
    expect(scope.dml).toBe(42);
    expect(scope.ddlSamples.length).toBe(2);
  });

  it("耗时与速率文案在毫秒、秒、分钟三档都对", () => {
    expect(msText(0)).toBe("0 ms");
    expect(msText(612)).toBe("612 ms");
    expect(msText(4900)).toBe("4.9 s");
    expect(msText(125_000)).toBe("2 分 5 秒");
    expect(rateText(1024)).toBe("1024 条/秒");
    expect(rateText(3.24)).toBe("3.2 条/秒");
    expect(rateText(0)).toBe("—");
  });
});

describe("分组执行的批次规划", () => {
  const stmt = (text: string) => ({ text });

  it("连续 DML 按 16 条一批，尾巴照样成批", () => {
    const plan = planChunks(Array.from({ length: 20 }, () => stmt("update T set C = 1 where id = 1")));
    expect([...plan.entries()]).toEqual([[0, 16], [16, 20]]);
    expect(SCRIPT_CHUNK).toBe(16);
  });

  it("查询自己单条走，并且把前后的 DML 断开（别把游标位吃光）", () => {
    const plan = planChunks([
      stmt("insert into T values (1)"),
      stmt("insert into T values (2)"),
      stmt("select * from T"),
      stmt("insert into T values (3)"),
      stmt("insert into T values (4)"),
      stmt("insert into T values (5)"),
    ]);
    // 第 3 条是查询 ⇒ 前两句一批、后三句一批；查询本身不在任何批里
    expect([...plan.entries()]).toEqual([[0, 2], [3, 6]]);
    expect(plan.has(2)).toBe(false);
  });

  it("单条、全查询、空脚本都不成批", () => {
    expect(planChunks([stmt("insert into T values (1)")]).size).toBe(0);
    expect(planChunks([stmt("select 1 from dual"), stmt("with x as (select 1 from dual) select * from x")]).size).toBe(0);
    expect(planChunks([]).size).toBe(0);
  });

  it("PL/SQL 块与 DDL 都算可成批（只有 query 例外）", () => {
    const plan = planChunks([
      stmt("begin null; end;"),
      stmt("alter table T add (C number)"),
      stmt("call pkg.job()"),
    ]);
    expect([...plan.entries()]).toEqual([[0, 3]]);
  });
});
