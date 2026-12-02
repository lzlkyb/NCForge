import { dbApi, type ExecResult, type ScriptStmtResult } from "./dbApi";

/**
 * 脚本执行的「预取」层：把接下来十几条语句一次性交给引擎，循环里按 `resultId` 取用。
 *
 * 省下的是两条**每条语句都要付**的钱（同一台库实测）：一次 IPC 往返（约 0.3ms）、
 * 以及每条语句后面那次 `dbms_output.get_line`——那是一次完整的数据库往返（约 4ms）。
 * 合起来 5.15ms/条 → 2.37ms/条（约 2.2 倍）。
 *
 * 🔴 为什么是「预取 + 命中就复用」而不是把循环搬进引擎：逐条写回（游标注册、事务状态、
 * 历史、结果预算、断线归档）全在 `execOne` 里，搬走等于重写一遍最容易出错的那段。
 * 这里只提前「发命令」这一步，命中不了就原样走老路——**预取永远是优化，不是正确性前提**。
 *
 * 三条安全边界：
 * 1. 一批里引擎跑到出错那条就收手（`onError=stop`），后面的语句没执行；前端拿到几条
 *    就交几条，剩下的自然回到单条路径（此时循环早已因出错停下）。
 * 2. 整批命令级失败（会话断了 / 桥挂了 / 整批超时）：已登记的 id **一律抛这个错**，
 *    不回落去重发——重发可能把已经跑过的 DML 再跑一遍。
 * 3. `slot-gone` 是例外：那条会话整条没了，批里的语句一句都没跑，清掉预取让
 *    单条路径去走它的「重开槽再试一次」。
 */

interface Chunk {
  /** 这一批请求过的结果标识：不在里面的 id 直接当「没预取到」。 */
  ids: Set<string>;
  hits: Map<string, ScriptStmtResult>;
  /** 命令级失败。 */
  error?: unknown;
  /** 一批跑完后置位（无论成败）。 */
  ready: Promise<void>;
}

let active: Chunk | null = null;

/** 命令级错误的码（`parseDbError` 那套 `code|message` 前缀）。 */
function codeOf(e: unknown): string {
  const text = typeof e === "string" ? e : e instanceof Error ? e.message : "";
  const at = text.indexOf("|");
  return at > 0 ? text.slice(0, at) : "";
}

/**
 * 预取一批。**不 await**：调用方在循环里继续走，轮到某条时 `takeBuffered` 再等。
 *
 * 结果按 `resultId` 存起来，并把引擎按组返回的 `dbms_output` 行贴回对应那条。
 */
export function startChunk(
  connId: string,
  slot: string | null | undefined,
  stmts: { sql: string; resultId: string }[],
  opts: { maxRows: number; timeoutSec: number; onError: "stop" | "continue" },
): void {
  if (stmts.length === 0) return;
  const chunk: Chunk = {
    ids: new Set(stmts.map((s) => s.resultId)),
    hits: new Map(),
    ready: Promise.resolve(),
  };
  let release: () => void = () => {};
  chunk.ready = new Promise<void>((resolve) => (release = resolve));
  active = chunk;
  void dbApi
    .execScript(connId, stmts, opts.maxRows, opts.timeoutSec, slot, opts.onError)
    .then((out) => {
      // 输出按「第几条之后取到的」分组回来，贴回那一条自己的 output 里
      const lines = new Map<number, string[]>();
      for (const [index, rows] of out.outputs ?? []) lines.set(index, rows);
      out.results.forEach((result, i) => {
        const at = i + 1;
        const mine = lines.get(at);
        // 错误结果可能不带 output（引擎只给 kind/errorCode/error），合并时要兜住
        const merged = mine ? { ...result, output: [...(result.output ?? []), ...mine] } : result;
        chunk.hits.set(stmts[i].resultId, out.reconnected ? { ...merged, reconnected: true } : merged);
      });
    })
    .catch((e: unknown) => {
      chunk.error = e;
      // slot-gone：那条会话整条没了，这一批一句都没跑，交回单条路径去重开槽
      if (codeOf(e) === "slot-gone" && active === chunk) active = null;
    })
    .finally(release);
}

/**
 * 取一条预取结果。
 *
 * 返回 `undefined` = 这条不在当前批次里（或批次已被丢弃），调用方自己发命令。
 * 命令级失败**抛**，与单条执行的失败同形（`code|message`），`execOne` 的
 * `parseDbError` / `dbCancelled` 都不用改。
 */
export async function takeBuffered(resultId: string): Promise<ExecResult | undefined> {
  const chunk = active;
  if (!chunk || !chunk.ids.has(resultId)) return undefined;
  await chunk.ready;
  if (chunk.error !== undefined) {
    // 槽整条被回收：这一批一句都没跑，交回单条路径去走「重开槽再试一次」
    if (codeOf(chunk.error) === "slot-gone") return undefined;
    throw chunk.error;
  }
  const hit = chunk.hits.get(resultId);
  if (hit?.kind === "error") {
    // 槽整条没了：交给单条路径去重开槽，别把已经跑过的语句重发一遍
    if (hit.errorCode === "slot-gone") return undefined;
    // 🔴 批里单条失败必须回到单条执行那条 catch：它负责 friendlyDbError、
    // isConnLost、cancelled、事务状态与错误结果项。直接把结果对象交给 execOne
    // 会被当成成功的 `update` 写回（ExecResult 里根本没有 error 变体）。
    throw new Error(`${hit.errorCode}|${hit.error}`);
  }
  return hit;
}

/** 脚本结束（成功、出错、被停止）时清掉，别让下一趟脚本捡到上一趟的结果。 */
export function clearChunk(): void {
  active = null;
}

/**
 * 同步判断：这条语句**已经在引擎里跑完**、只是循环还没处理到。
 *
 * 点了「停止」时引擎最多还能把当前这一批跑掉几条，那些语句的数据库效果已经发生，
 * 不能当成「没执行」——回执必须把它们计进去。判据只看已落地的结果，
 * 命中才继续循环（并且不会再发新命令），否则立刻收手。
 */
export function hasBuffered(resultId: string): boolean {
  return active?.hits.has(resultId) ?? false;
}
