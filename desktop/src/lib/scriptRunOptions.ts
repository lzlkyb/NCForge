import type { DbEnv } from "./dbApi";
import type { ScriptOnError } from "./dbStore";
import type { ScriptResultMode } from "./scriptRun";

/**
 * 「执行整个脚本」的策略：按连接记住上一次的选择。
 *
 * 三条默认值都等于**改造前就在跑的行为**（停止 / 整段一个事务 / 超过 10 条出回执），
 * 所以第一次装上不改变任何人的肌肉记忆。
 *
 * 生产库上不记「跳过并继续」：一次勾完就一直跳过，等于把「出错还继续写」变成默认。
 */

const KEY = "ncforge.scriptPolicy.v1";

export interface ScriptPolicy {
  onError: ScriptOnError;
  /** 每 N 条提交；0 = 脚本结束（整段一个事务）。 */
  commitEvery: number;
  result: ScriptResultMode;
}

export const DEFAULT_SCRIPT_POLICY: ScriptPolicy = { onError: "stop", commitEvery: 0, result: "auto" };
/** 提交间隔的可选值。0 是「脚本结束」。 */
export const COMMIT_CHOICES = [0, 50, 100, 500];

const isOnError = (v: unknown): v is ScriptOnError => v === "stop" || v === "rollback" || v === "ignore";

/** 把任意输入收成合法策略（存储被改坏、旧版本字段缺失都不该让界面炸）。 */
export function sanitizePolicy(raw: unknown, env?: DbEnv): ScriptPolicy {
  const p = (raw ?? {}) as Partial<Record<keyof ScriptPolicy, unknown>>;
  const onError = isOnError(p.onError) ? p.onError : DEFAULT_SCRIPT_POLICY.onError;
  const commitEvery = typeof p.commitEvery === "number" && Number.isFinite(p.commitEvery) && p.commitEvery > 0
    ? Math.floor(p.commitEvery)
    : 0;
  const result: ScriptResultMode = p.result === "each" ? "each" : "auto";
  // 🔴 生产库不记忆「跳过并继续」：回落成停止，避免一次勾选变成永久静默跳过。
  return { onError: env === "prod" && onError === "ignore" ? "stop" : onError, commitEvery, result };
}

type Table = Record<string, ScriptPolicy>;

function readTable(): Table {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Table) : {};
  } catch {
    return {};
  }
}

export function loadScriptPolicy(connId: string | null | undefined, env?: DbEnv): ScriptPolicy {
  if (!connId) return sanitizePolicy(DEFAULT_SCRIPT_POLICY, env);
  const stored = readTable()[connId];
  return sanitizePolicy(stored ?? DEFAULT_SCRIPT_POLICY, env);
}

export function saveScriptPolicy(connId: string | null | undefined, policy: ScriptPolicy, env?: DbEnv): void {
  if (!connId) return;
  const next = sanitizePolicy(policy, env);
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...readTable(), [connId]: next }));
  } catch {
    // 存储被禁（隐私模式）时本次会话仍按 next 生效，只是下次要重选
  }
}
