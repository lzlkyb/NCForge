import type { ResultEntry, ScriptOnError, ScriptStep, SqlBatch } from "./dbStore";
import { pendingResults } from "./dbResultLayout";
import { stmtKind } from "./sqlSplit";

/**
 * 大量脚本执行的「回执」口径：阈值、页签数、汇总、失败表、明细筛选。
 *
 * 全部是纯函数——`ResultPanel` 只负责画，判据都在这里，这样「结果项数不随语句数
 * 增长」才能被单测钉住（不是靠看一眼 JSX）。
 */

/** 语句数超过它就切成「一张脚本回执」（设计稿 06：阈值先写死，之后可做设置项）。 */
export const SCRIPT_TAB_LIMIT = 10;
/** 分组执行一批多少条。太小摊不掉开销，太大则「点停止」后多跑几条、游标也占得更久。 */
export const SCRIPT_CHUNK = 16;
/** 回执里给几个查询结果留页签；其余从回执的「查询结果」里点开。 */
export const SCRIPT_RESULT_KEEP = 3;
/** 明细里「慢」的门槛。 */
export const SLOW_MS = 500;
/** 失败原因入库前的截断长度（完整错误在结果页里）。 */
export const ERROR_KEEP = 300;

export function isScriptRun(batch?: SqlBatch | null): boolean {
  // 判据是「这一趟真的建了回执」，不是再数一遍语句数：结果形态是 `runStatements`
  // 开跑时定下的（阈值 + 用户可能选了「每条一个」），UI 不能自己算第二遍。
  return !!batch?.script;
}

/** 结果形态：`auto` = 超过阈值就出回执；`each` = 仍然每条一个结果页签。 */
export type ScriptResultMode = "auto" | "each";

/** 这一趟要不要出回执（`runStatements` 开跑时调一次）。 */
export function needsReceipt(count: number, mode: ScriptResultMode = "auto"): boolean {
  return mode === "auto" && count > SCRIPT_TAB_LIMIT;
}

/** 脚本回执自己的页签 id（不在 `tab.results` 里，所以各处都要显式判它）。 */
export function scriptViewId(batchId: number): string {
  return `script:${batchId}`;
}

export function isScriptView(view: string | null | undefined): boolean {
  return !!view && view.startsWith("script:");
}

export interface ScriptSummary {
  total: number;
  done: number;
  ok: number;
  failed: number;
  /** 因出错（或用户停止）没跑的条数。 */
  skipped: number;
  ms: number;
  /** 条/秒。 */
  rate: number;
  slowest: number;
  running: boolean;
}

export function summarize(batch: SqlBatch, now = Date.now()): ScriptSummary {
  const s = batch.script;
  const total = batch.statements.length;
  const done = batch.completed;
  const started = s?.startedAt ?? now;
  const ms = Math.max(0, (s?.endedAt ?? now) - started);
  const failed = s?.failed ?? 0;
  // 跑完（无论成败）时「跳过」只由总数减已完成得出；策略是 ignore 时通常为 0。
  const skipped = Math.max(0, total - done);
  const ok = s?.ok ?? Math.max(0, done - failed);
  let slowest = 0;
  for (const step of s?.steps ?? []) slowest = Math.max(slowest, step.ms);
  return { total, done, ok, failed, skipped, ms, rate: ms > 0 ? (done / ms) * 1000 : 0, slowest, running: batch.status === "running" };
}

/** 失败表的一行（结构同 `dbActions.ScriptFailure`，可直接喂给 `failuresToSql`）。 */
export interface ScriptFailureRow {
  index: number;
  line: number;
  text: string;
  error: string;
}

/**
 * 失败清单：条号、行号、原文、原因。
 *
 * 从 `steps` 取而不是从结果页拿：跳过模式下一半的错误结果没有页签，
 * 只剩 steps 这一份完整的账。
 */
export function failuresOf(batch: SqlBatch): ScriptFailureRow[] {
  const stmt = (index: number) => batch.statements[index - 1];
  return (batch.script?.steps ?? [])
    .filter((step) => !step.ok)
    .map((step) => ({
      index: step.index,
      line: stmt(step.index)?.startLine ?? 1,
      text: stmt(step.index)?.sql ?? "",
      error: step.error ?? "执行失败",
    }));
}

/** 明细列表：`abnormal` 只列失败与 >500ms 的慢语句，`all` 是全部（窗口化渲染）。 */
export function detailSteps(batch: SqlBatch, mode: "abnormal" | "all"): ScriptStep[] {
  const steps = batch.script?.steps ?? [];
  return mode === "all" ? steps : steps.filter((step) => !step.ok || step.ms >= SLOW_MS);
}

/** 脚本里查询结果的前几个：只有它们占页签，其余从回执里点开。 */
export function scriptTabResults(results: ResultEntry[], keep = SCRIPT_RESULT_KEEP): ResultEntry[] {
  const rows = results.filter((result) => result.kind === "rows");
  return rows.length > keep ? rows.slice(0, keep) : rows;
}

/**
 * 要不要为「还没执行的语句」铺待执行页签。
 *
 * 回执模式下**一条都不铺**：5000 条语句就是 5000 个 `<button>`，而进度每条更新一次，
 * 累计纯渲染 76 秒（见 `.workbuddy/memory/2026-12-02.md` 的实测）。单条替换查询同理
 * ——它的状态在页头。其余情况维持原样（待执行页签能看出「跑到第几条」）。
 */
export function pendingTabs(batch: SqlBatch | undefined, hasResults: boolean) {
  if (isScriptRun(batch)) return [];
  if (hasResults && batch?.statements.length === 1) return [];
  return pendingResults({ batch });
}

/** 失败与慢语句之外还折叠了多少条查询结果（回执底部那行计数用）。 */
export function foldedResults(results: ResultEntry[], keep = SCRIPT_RESULT_KEEP): ResultEntry[] {
  return results.filter((result) => result.kind === "rows").slice(keep);
}

export interface RollbackScope {
  /** 已执行且可回滚的 DML 条数。 */
  dml: number;
  /** 已执行但撤不回来的 DDL 条数（Oracle 的 DDL 前会隐式提交）。 */
  ddl: number;
  /** 前几条 DDL 的原文（弹框里列举）。 */
  ddlSamples: string[];
}

/**
 * 「回滚到脚本开始」到底能撤什么。
 *
 * 只统计**已经成功执行**的语句：还没跑的不需要回滚，失败的本来就没生效。
 */
export function rollbackScope(batch: SqlBatch, samples = 2): RollbackScope {
  const steps = batch.script?.steps ?? [];
  let dml = 0;
  let ddl = 0;
  const ddlSamples: string[] = [];
  for (const step of steps) {
    if (!step.ok) continue;
    const sql = batch.statements[step.index - 1]?.sql ?? "";
    if (stmtKind(sql) === "ddl") {
      ddl++;
      if (ddlSamples.length < samples) ddlSamples.push(sql);
    } else if (stmtKind(sql) !== "query") {
      dml++;
    }
  }
  return { dml, ddl, ddlSamples };
}

/** 开跑前的预估（还没执行，只能按语句类型数）。 */
export function preflightScope(sqls: string[]): { writes: number; dml: number; ddl: number } {
  let writes = 0;
  let dml = 0;
  let ddl = 0;
  for (const sql of sqls) {
    const kind = stmtKind(sql);
    if (kind === "query") continue;
    writes++;
    if (kind === "ddl") ddl++;
    else dml++;
  }
  return { writes, dml, ddl };
}

export function msText(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0 ms";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const min = Math.floor(ms / 60_000);
  return `${min} 分 ${Math.round((ms % 60_000) / 1000)} 秒`;
}

export function rateText(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return "—";
  return rate >= 100 ? `${Math.round(rate)} 条/秒` : `${rate.toFixed(1)} 条/秒`;
}

/** 策略的中文名（回执、设置面板、弹框共用一套文案）。 */
export const ON_ERROR_LABEL: Record<ScriptOnError, string> = {
  stop: "停止",
  rollback: "停止并回滚到脚本开始",
  ignore: "跳过并继续",
};

export function commitLabel(commitEvery: number): string {
  if (commitEvery <= 0) return "脚本结束（整段一个事务）";
  return `每 ${commitEvery} 条`;
}

/** 一条语句在明细里的展示标签。 */
export function stepTone(step: ScriptStep): "bad" | "slow" | null {
  if (!step.ok) return "bad";
  return step.ms >= SLOW_MS ? "slow" : null;
}

/**
 * 哪些连续语句可以凑成一批交给引擎（分组执行）。
 *
 * 只凑「不返回结果集」的语句：查询会占住一个分页游标，一批 16 条大查询就能把引擎的
 * 32 个游标位吃光（今天是一条一条来，游标用完即还）。查询照旧单条走——
 * 它们的耗时本来就在取数上，摊掉那点固定开销没意义。
 *
 * 返回 `Map<起始下标, 结束下标(不含)>`；单条不成批（省不下什么，还多一层状态）。
 */
export function planChunks(stmts: { text: string }[], size = SCRIPT_CHUNK): Map<number, number> {
  const plan = new Map<number, number>();
  let start = -1;
  const flush = (end: number) => {
    if (start >= 0 && end - start > 1) plan.set(start, end);
    start = -1;
  };
  stmts.forEach((s, i) => {
    if (stmtKind(s.text) === "query") {
      flush(i);
      return;
    }
    if (start < 0) start = i;
    if (i - start + 1 >= size) flush(i + 1);
  });
  flush(stmts.length);
  return plan;
}
