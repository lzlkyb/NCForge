// 调试会话的前端镜像。
//
// 后端（`commands/debug_cmds.rs`）持有 DAP 连接与会话状态；这里只做三件事：
// 1. 把 `debug-status` / `debug-event` 收成 React 能用的快照（按中间件/客户端分槽）；
// 2. 把「暂停 → 拉调用栈 → 选中帧 → 拉变量」串成一次动作（面板与 gutter 共用）；
// 3. 记住当前面板正在看哪个目标：两个 JVM 各自暂停，切换时互不覆盖对方的状态。
//
// 断点下发在 `debugSync.ts`：触发源不同（用户改断点 vs DAP 事件），不混在一个状态机里。
// 路径口径：进出都是真实路径；影子工程只在 Rust 内部，前端永远不该看到。
import { useEffect, useSyncExternalStore } from "react";
import { setSession } from "./workspaceSession";
import { getWorkbenchLayout } from "./workbenchLayout";
import { prepareDebugSourceNavigation } from "./debugSourceNavigation";
import { toggleBreakpointAt } from "./breakpoints";
import {
  DEBUG_TARGETS,
  debugContinue,
  debugDataBreakpointInfo,
  debugEvaluate,
  debugExceptionInfo,
  debugPause,
  debugRestartFrame,
  debugScopes,
  debugSetExceptionBreakpoints,
  debugSetVariable,
  debugStackTrace,
  debugStart,
  debugStatus,
  debugStep,
  debugTargetLabel,
  debugStop,
  debugThreads,
  debugVariables,
  onDebugEvent,
  onDebugStatus,
} from "./debug";
import type {
  DapScope,
  DapStackFrame,
  DapThread,
  DapVariable,
  DebugEvent,
  DebugState,
  DebugStatus,
  DebugTarget,
  RemoteEndpoint,
} from "./debug";
import { applyBreakpointEvent, resetBreakpointSync, startBreakpointSync, syncBreakpoints } from "./debugSync";
import { addWatchpoint } from "./watchpoints";
import {
  resetWatchpointSync,
  startWatchpointSync,
  syncWatchpoints,
} from "./watchpointSync";

export type DebugAction = "resume" | "over" | "into" | "out";
export type DebugBusy = "attach" | "detach" | null;

/** 一条监视表达式与其最近一次求值结果。 */
export interface DebugWatch {
  expression: string;
  result: string | null;
  type: string | null;
  error: string | null;
  evaluating: boolean;
}

/** 控制台里的一行：表达式 + 结果（或错误）。 */
export interface DebugConsoleEntry {
  id: number;
  expression: string;
  result: string | null;
  type: string | null;
  error: string | null;
  pending: boolean;
}

/** 异常停靠的现场（`exceptionInfo` 的结果）。 */
export interface DebugException {
  id: string | null;
  description: string | null;
  message: string | null;
}

/** 作用域或 variablesReference 的读取状态；空数组只有 loaded=true 才是真正的「没有内容」。 */
export interface DebugReadState {
  loading: boolean;
  loaded: boolean;
  error: string | null;
}

export type DebugVariableRead = DebugReadState;

/** 监视条数上限：再多就盖住变量区，而且 IDE 里也没人挂几十条。 */
export const MAX_DEBUG_WATCHES = 12;

/** 控制台保留的行数上限：足够回溯一次会话，又不会无限吃内存。 */
export const MAX_DEBUG_CONSOLE = 200;

/** 单个目标的暂停现场。面板一次只展示一个目标，另一个在后台保留。 */
interface TargetState {
  status: DebugStatus;
  paused: boolean;
  threadId: number | null;
  threads: DapThread[];
  frames: DapStackFrame[];
  frameId: number | null;
  scopes: DapScope[];
  /** scopes 请求自身的状态；不能靠 scopes=[] 猜测正在加载还是合法为空。 */
  scopeRead: DebugReadState;
  /** key = variablesReference（DAP 用数字字符串做键，读的时候能用数字索引）。 */
  variables: Record<number, DapVariable[]>;
  /** 每个引用的读取状态；变量读取失败不能伪装成空数组。 */
  variableReads: Record<number, DebugVariableRead>;
  /** 每次 stopped +1：同一帧连停两次也能让面板重新定位到编辑器。 */
  stopSeq: number;
  busy: DebugBusy;
  error: string | null;
  /** 停下的原因（breakpoint / step / pause / exception …）。 */
  stopReason: string | null;
  /** 适配器给的一句话（异常时通常是完整栈文本）。 */
  stopText: string | null;
  /** 异常停靠时补拉的详情。 */
  exception: DebugException | null;
  /** 控制台历史（跨暂停保留，断开时清空）。 */
  console: DebugConsoleEntry[];
}

/** 面板页签与底部小灯要的目标摘要。 */
export interface DebugTargetInfo {
  state: DebugState;
  paused: boolean;
  busy: DebugBusy;
}

export interface DebugSnapshot extends TargetState {
  /** 面板当前展示的目标。 */
  target: DebugTarget;
  /** 监视表达式：跨目标共享，切换目标后按新目标的栈帧重算。 */
  watches: DebugWatch[];
  targets: Record<DebugTarget, DebugTargetInfo>;
  anyPaused: boolean;
  /** 当前启用的异常断点过滤器 id（跨目标共享）。 */
  enabledFilters: string[];
  /** 断点停住时是否把其他线程一并挂起（跨目标共享的会话偏好）。 */
  suspendAll: boolean;
}

const EXCEPTION_FILTER_KEY = "ncforge-debug-exception-filters";

/** 挂起策略偏好。默认开：适配器是 EVENT_THREAD 单线程挂起，NC 中间件后台线程多，
 *  不停全部会让用户看到「断点停了、界面还在跑」的割裂感。关闭则回到适配器默认行为。 */
const SUSPEND_ALL_KEY = "ncforge-debug-suspend-all";

function readSuspendAll(): boolean {
  try {
    const raw = localStorage.getItem(SUSPEND_ALL_KEY);
    return raw === null ? true : raw === "1";
  } catch {
    return true;
  }
}

let suspendAll = readSuspendAll();
let enabledFilters = readEnabledFilters();

function persistSuspendAll(): void {
  try {
    localStorage.setItem(SUSPEND_ALL_KEY, suspendAll ? "1" : "0");
  } catch {
    // 隐私模式：本次会话内仍生效
  }
}

/** 改「停住时挂起全部线程」。只影响下一次停住，不改已暂停现场的线程状态。 */
export function setSuspendAll(value: boolean): void {
  if (suspendAll === value) return;
  suspendAll = value;
  persistSuspendAll();
  commit();
}

function readEnabledFilters(): string[] {
  try {
    const raw = localStorage.getItem(EXCEPTION_FILTER_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed)
      ? parsed.filter((f): f is string => typeof f === "string")
      : [];
  } catch {
    return [];
  }
}

function persistEnabledFilters(): void {
  try {
    localStorage.setItem(EXCEPTION_FILTER_KEY, JSON.stringify(enabledFilters));
  } catch {
    // 隐私模式：本次会话内仍生效
  }
}

const stoppedStatus = (target: DebugTarget): DebugStatus => ({
  target,
  state: "stopped",
  module: null,
  dapPort: null,
  jdwpPort: null,
  jdwpHost: null,
  message: "",
  exceptionFilters: [],
});

const emptyTarget = (target: DebugTarget): TargetState => ({
  status: stoppedStatus(target),
  paused: false,
  threadId: null,
  threads: [],
  frames: [],
  frameId: null,
  scopes: [],
  scopeRead: { loading: false, loaded: false, error: null },
  variables: {},
  variableReads: {},
  stopSeq: 0,
  busy: null,
  error: null,
  stopReason: null,
  stopText: null,
  exception: null,
  console: [],
});

const states: Record<DebugTarget, TargetState> = {
  server: emptyTarget("server"),
  client: emptyTarget("client"),
  remote: emptyTarget("remote"),
};
let active: DebugTarget = "server";
let watches: DebugWatch[] = [];

const listeners = new Set<() => void>();

function rebuild(): DebugSnapshot {
  const st = states[active];
  return {
    ...st,
    target: active,
    watches,
    targets: {
      server: { state: states.server.status.state, paused: states.server.paused, busy: states.server.busy },
      client: { state: states.client.status.state, paused: states.client.paused, busy: states.client.busy },
      remote: { state: states.remote.status.state, paused: states.remote.paused, busy: states.remote.busy },
    },
    anyPaused: states.server.paused || states.client.paused || states.remote.paused,
    enabledFilters,
    suspendAll,
  };
}

let snap: DebugSnapshot = rebuild();

function commit(): void {
  snap = rebuild();
  listeners.forEach((l) => l());
}

/** 改当前目标的现场（面板里的按钮与选择都走这里）。 */
function set(patch: Partial<TargetState & { watches: DebugWatch[] }>): void {
  const { watches: nextWatches, ...rest } = patch;
  if (nextWatches !== undefined) watches = nextWatches;
  states[active] = { ...states[active], ...rest };
  commit();
}

/** 改任意目标的现场；事件可能来自用户正在看的另一边。 */
function setFor(target: DebugTarget, patch: Partial<TargetState>): void {
  states[target] = { ...states[target], ...patch };
  commit();
}

const subscribe = (cb: () => void): (() => void) => {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
};

export const getDebugSnapshot = (): DebugSnapshot => snap;
export const subscribeDebug = subscribe;

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 切帧 / 继续运行时作废在途请求；epoch 防 A→B→A 回绕，变量上下文按 ref 记录。 */
const sceneEpochs: Record<DebugTarget, number> = { server: 0, client: 0, remote: 0 };
const stopEpochs: Record<DebugTarget, number> = { server: 0, client: 0, remote: 0 };
const variableContexts: Record<DebugTarget, Map<number, number>> = {
  server: new Map(),
  client: new Map(),
  remote: new Map(),
};
const variableRequests = new Map<string, number>();
const watchRequests = new Map<string, number>();

interface DebugStopIdentity {
  paused: boolean;
  stopSeq: number;
  threadId: number | null;
  stopEpoch: number;
}

interface DebugSceneIdentity extends DebugStopIdentity {
  frameId: number | null;
  sceneEpoch: number;
}

interface DebugVariableIdentity extends DebugSceneIdentity {
  ref: number;
  variableContext: number;
  request: number;
}

function captureStop(target: DebugTarget): DebugStopIdentity {
  const st = states[target];
  return {
    paused: st.paused,
    stopSeq: st.stopSeq,
    threadId: st.threadId,
    stopEpoch: stopEpochs[target],
  };
}

function isCurrentStop(target: DebugTarget, identity: DebugStopIdentity): boolean {
  const st = states[target];
  return st.paused === identity.paused
    && st.stopSeq === identity.stopSeq
    && st.threadId === identity.threadId
    && stopEpochs[target] === identity.stopEpoch;
}

function captureScene(target: DebugTarget): DebugSceneIdentity {
  const st = states[target];
  return { ...captureStop(target), frameId: st.frameId, sceneEpoch: sceneEpochs[target] };
}

function isCurrentScene(target: DebugTarget, identity: DebugSceneIdentity): boolean {
  const st = states[target];
  return isCurrentStop(target, identity)
    && st.frameId === identity.frameId
    && sceneEpochs[target] === identity.sceneEpoch;
}

function captureVariableIdentity(target: DebugTarget, ref: number): DebugVariableIdentity {
  const variableContext = variableContexts[target].get(ref) ?? 0;
  variableContexts[target].set(ref, variableContext);
  return {
    ...captureScene(target),
    ref,
    variableContext,
    request: variableRequests.get(variableKey(target, ref)) ?? 0,
  };
}

function isCurrentVariable(target: DebugTarget, identity: DebugVariableIdentity): boolean {
  return isCurrentScene(target, identity)
    && (variableContexts[target].get(identity.ref) ?? 0) === identity.variableContext
    && variableRequests.get(variableKey(target, identity.ref)) === identity.request;
}

function invalidateVariableReads(target: DebugTarget): void {
  sceneEpochs[target]++;
  for (const [ref, context] of variableContexts[target]) {
    variableContexts[target].set(ref, context + 1);
  }
}

function invalidateStop(target: DebugTarget): void {
  stopEpochs[target]++;
  invalidateVariableReads(target);
}

function variableKey(target: DebugTarget, ref: number): string {
  return `${target}:${ref}`;
}

async function readVariables(
  target: DebugTarget,
  ref: number,
  start = 0,
  append = false,
): Promise<void> {
  if (ref <= 0) return;
  const key = variableKey(target, ref);
  const request = (variableRequests.get(key) ?? 0) + 1;
  variableRequests.set(key, request);
  const identity = captureVariableIdentity(target, ref);
  const current = () => isCurrentVariable(target, identity);
  setFor(target, {
    variableReads: {
      ...states[target].variableReads,
      [ref]: { loading: true, loaded: states[target].variableReads[ref]?.loaded ?? false, error: null },
    },
  });
  try {
    const vars = (await debugVariables(target, ref, start, DEBUG_VARIABLE_PAGE)).variables ?? [];
    if (!current()) return;
    const previous = append ? states[target].variables[ref] ?? [] : [];
    const merged = [...previous];
    const seen = new Set(merged.map((v) => v.name));
    for (const v of vars) {
      if (seen.has(v.name)) continue;
      seen.add(v.name);
      merged.push(v);
    }
    setFor(target, {
      variables: { ...states[target].variables, [ref]: merged },
      variableReads: { ...states[target].variableReads, [ref]: { loading: false, loaded: true, error: null } },
    });
  } catch (e) {
    if (!current()) return;
    setFor(target, {
      variableReads: {
        ...states[target].variableReads,
        [ref]: { loading: false, loaded: states[target].variableReads[ref]?.loaded ?? false, error: errText(e) },
      },
    });
  }
}

const idleFields = (target: DebugTarget): Partial<TargetState> => {
  invalidateStop(target);
  return {
    paused: false,
    threadId: null,
    threads: [],
    frames: [],
    frameId: null,
    scopes: [],
    scopeRead: { loading: false, loaded: false, error: null },
    variables: {},
    variableReads: {},
    stopReason: null,
    stopText: null,
    exception: null,
  };
};

/** 继续/步进失败后恢复暂停现场；在途读取已被 idleFields 作废，需按新上下文重取。 */
function restorePausedState(target: DebugTarget, previous: TargetState, error: string): void {
  states[target] = { ...previous, error };
  commit();
  if (previous.scopeRead.loading) {
    if (previous.frameId !== null) void selectFrameFor(target, previous.frameId);
    else if (previous.threadId !== null) void loadStack(target, previous.threadId);
    return;
  }
  for (const scope of previous.scopes) {
    const read = previous.variableReads[scope.variablesReference];
    if (scope.variablesReference > 0 && (!read || read.loading)) {
      void readVariables(target, scope.variablesReference);
    }
  }
}

/** 继续/断开后旧帧已经不存在：结果作废，但表达式留着，下次停住再算。 */
function clearWatchResults(): void {
  watches = watches.map((w) => ({ ...w, result: null, type: null, error: null, evaluating: false }));
}

// ── 事件 → 快照 ────────────────────────────────────────────────────────────
function num(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null;
}

async function loadStack(target: DebugTarget, threadId: number): Promise<void> {
  const identity = captureStop(target);
  try {
    const r = await debugStackTrace(target, threadId);
    if (!isCurrentStop(target, identity)) return;
    const frames = r.stackFrames ?? [];
    setFor(target, { frames });
    const first = frames.find((f) => f.id > 0);
    if (first) void selectFrameFor(target, first.id);
    else setFor(target, { scopeRead: { loading: false, loaded: true, error: null } });
  } catch (e) {
    if (!isCurrentStop(target, identity)) return;
    const message = errText(e);
    setFor(target, { error: message, scopeRead: { loading: false, loaded: false, error: message } });
  }
}

async function selectFrameFor(target: DebugTarget, frameId: number): Promise<void> {
  invalidateVariableReads(target);
  setFor(target, {
    frameId,
    scopes: [],
    scopeRead: { loading: true, loaded: false, error: null },
    variables: {},
    variableReads: {},
  });
  const identity = captureScene(target);
  try {
    const scopes = (await debugScopes(target, frameId)).scopes ?? [];
    if (!isCurrentScene(target, identity)) return;
    setFor(target, { scopes, scopeRead: { loading: false, loaded: true, error: null } });
    await Promise.all(scopes.map((scope) => readVariables(target, scope.variablesReference)));
    if (!isCurrentScene(target, identity)) return;
    refreshWatches(target, frameId);
  } catch (e) {
    if (!isCurrentScene(target, identity)) return;
    const message = errText(e);
    setFor(target, { error: message, scopeRead: { loading: false, loaded: false, error: message } });
  }
}

export async function selectFrame(frameId: number): Promise<void> {
  return selectFrameFor(active, frameId);
}

/** 重试当前变量上下文：栈读取失败时重取栈，作用域失败时重取当前帧。 */
export async function retryVariableContext(): Promise<void> {
  const st = states[active];
  if (!st.paused || (st.frameId === null && st.threadId === null)) return;
  setFor(active, { error: null, scopeRead: { loading: true, loaded: false, error: null } });
  if (st.frameId !== null) await selectFrameFor(active, st.frameId);
  else if (st.threadId !== null) await loadStack(active, st.threadId);
}

/** 每次分页取多少条：够一屏，又不至于把上万元素的集合一次搬过桥。 */
export const DEBUG_VARIABLE_PAGE = 100;

/**
 * 展开一个复合变量（变量树按需拉，别在暂停那一拍把整棵树全取回来）。
 *
 * `start` 用于集合分页：不带 start 是首次展开；带上就是「加载更多」，
 * 结果按顺序追加。同一个引用已经有数据时首次展开直接返回（幂等）。
 */
export async function expandVariables(ref: number, start?: number): Promise<void> {
  const target = active;
  if (ref <= 0) return;
  const existing = states[target].variables[ref];
  if (!start && existing && !states[target].variableReads[ref]?.error) return;
  await readVariables(target, ref, start ?? 0, start !== undefined);
}

/** 重试一个读取失败的引用；已有页保留，从当前已加载条数继续取。 */
export async function retryVariables(ref: number): Promise<void> {
  if (ref <= 0) return;
  const target = active;
  const loaded = states[target].variables[ref]?.length ?? 0;
  await readVariables(target, ref, loaded, loaded > 0);
}

/** 暂停时改写一个变量（DAP `setVariable`）。只改 JVM 现场，不改源码。 */
export async function setVariableValue(ref: number, name: string, value: string): Promise<void> {
  const target = active;
  const st = states[target];
  if (!st.paused || ref <= 0) return;
  const key = variableKey(target, ref);
  variableRequests.set(key, (variableRequests.get(key) ?? 0) + 1);
  const identity = captureVariableIdentity(target, ref);
  try {
    const result = await debugSetVariable(target, ref, name, value);
    if (!isCurrentVariable(target, identity)) return;
    const list = states[target].variables[ref] ?? [];
    const read = states[target].variableReads[ref];
    setFor(target, {
      variables: {
        ...states[target].variables,
        [ref]: list.map((v) =>
          v.name === name
            ? {
                ...v,
                value: typeof result.value === "string" ? result.value : v.value,
                type: typeof result.type === "string" ? result.type : v.type,
                variablesReference:
                  typeof result.variablesReference === "number"
                    ? result.variablesReference
                    : v.variablesReference,
              }
            : v,
        ),
      },
      variableReads: {
        ...states[target].variableReads,
        [ref]: { loading: false, loaded: read?.loaded ?? false, error: null },
      },
      error: null,
    });
    // 变量变了，监视表达式里的关联值也要跟着变
    if (identity.frameId !== null) refreshWatches(target, identity.frameId);
  } catch (e) {
    if (!isCurrentVariable(target, identity)) return;
    const read = states[target].variableReads[ref];
    setFor(target, {
      error: errText(e),
      variableReads: {
        ...states[target].variableReads,
        [ref]: { loading: false, loaded: read?.loaded ?? false, error: read?.error ?? null },
      },
    });
    throw e;
  }
}

// ── 字段观察点 ──────────────────────────────────────────────────────────────
/**
 * 给变量树里的一个字段加观察点（变量行的「眼睛」按钮），返回加入结果。
 *
 * 🔴 dataId 必须问适配器要（`dataBreakpointInfo`）：java-debug 0.32.0 的 dataId 是
 * 「对象运行时类型名#字段名」，本地拼不出来——子类实例的字段可能声明在父类，
 * 运行时类型名未必是声明类，适配器按 ObjectReference 解析出来的才是真相。
 * 局部变量的引用解析不到 ObjectReference，适配器直接报错，所以入口只开在
 * 「已展开对象的字段行」上（parentRef > 0）。加入清单后 `watchpointSync`
 * 会自动整批下发，不需要在这里碰适配器的 setDataBreakpoints。
 */
export async function watchField(parentRef: number, name: string): Promise<"added" | "exists"> {
  const target = active;
  if (parentRef <= 0) return "exists";
  const info = await debugDataBreakpointInfo(target, parentRef, name);
  const dataId = typeof info.dataId === "string" ? info.dataId.trim() : "";
  if (!dataId) throw new Error(`适配器没有给出字段 ${name} 的观察点身份（dataId）`);
  return addWatchpoint({ dataId, accessType: "readWrite" }) ? "added" : "exists";
}

// ── 监视表达式 ─────────────────────────────────────────────────────────────
/** 求值回复 → 面板要的 { result, type }。非字符串的 result（少见）序列化后显示。 */
function formatResult(body: Record<string, unknown>): { result: string; type: string | null } {
  const raw = body.result;
  const result = typeof raw === "string" ? raw : raw == null ? "" : JSON.stringify(raw);
  return { result, type: typeof body.type === "string" ? body.type : null };
}

async function evaluateWatch(target: DebugTarget, frameId: number, expression: string): Promise<void> {
  const key = `${target}:${expression}`;
  const request = (watchRequests.get(key) ?? 0) + 1;
  watchRequests.set(key, request);
  const identity = captureScene(target);
  const current = () => target === active
    && watchRequests.get(key) === request
    && isCurrentScene(target, identity);
  const apply = (patch: Partial<DebugWatch>): void => {
    if (!current()) return;
    watches = watches.map((w) => (w.expression === expression ? { ...w, ...patch } : w));
    commit();
  };
  apply({ evaluating: true, error: null });
  try {
    const body = await debugEvaluate(target, expression, frameId, "watch");
    apply({ evaluating: false, ...formatResult(body) });
  } catch (e) {
    apply({ evaluating: false, result: null, error: errText(e) });
  }
}

/** 每次停住/切换栈帧都把全部监视重算一遍（DAP 的求值上下文跟着 frame 走）。 */
function refreshWatches(target: DebugTarget, frameId: number): void {
  const st = states[target];
  if (!st.paused || st.frameId !== frameId || watches.length === 0) return;
  for (const w of watches) void evaluateWatch(target, frameId, w.expression);
}

export async function addWatch(expression: string): Promise<void> {
  const expr = expression.trim();
  if (!expr || watches.some((w) => w.expression === expr)) return;
  if (watches.length >= MAX_DEBUG_WATCHES) return;
  watches = [...watches, { expression: expr, result: null, type: null, error: null, evaluating: false }];
  commit();
  const st = states[active];
  if (st.paused && st.frameId) await evaluateWatch(active, st.frameId, expr);
}

export function removeWatch(expression: string): void {
  if (!watches.some((w) => w.expression === expression)) return;
  for (const target of DEBUG_TARGETS) {
    const key = `${target}:${expression}`;
    watchRequests.set(key, (watchRequests.get(key) ?? 0) + 1);
  }
  watches = watches.filter((w) => w.expression !== expression);
  commit();
}

// ── 调试控制台（REPL） ─────────────────────────────────────────────────────
let consoleSeq = 0;

/** 在控制台求值。暂停时才有上下文（DAP 的 evaluate 需要当前帧）。 */
export async function evaluateConsole(expression: string): Promise<void> {
  const expr = expression.trim();
  if (!expr) return;
  const target = active;
  const st = states[target];
  if (!st.paused || !st.frameId) return;
  const frameId = st.frameId;
  const id = ++consoleSeq;
  const identity = captureScene(target);
  const entry: DebugConsoleEntry = { id, expression: expr, result: null, type: null, error: null, pending: true };
  const push = (patch: Partial<DebugConsoleEntry>): void => {
    const list = states[target].console;
    states[target] = {
      ...states[target],
      console: list.map((e) => (e.id === id ? { ...e, ...patch } : e)),
    };
    commit();
  };
  setFor(target, { console: [...states[target].console, entry].slice(-MAX_DEBUG_CONSOLE) });
  try {
    const body = await debugEvaluate(target, expr, frameId, "repl");
    if (!isCurrentScene(target, identity)) {
      push({ pending: false, error: "上下文已变化，结果作废" });
      return;
    }
    push({ pending: false, ...formatResult(body) });
  } catch (e) {
    push({
      pending: false,
      error: isCurrentScene(target, identity) ? errText(e) : "上下文已变化，结果作废",
    });
  }
}

export function clearConsole(): void {
  setFor(active, { console: [] });
}

// ── 悬停求值 ───────────────────────────────────────────────────────────────
/** 悬停求值缓存：光标在同一个词上来回移时不该反复打适配器。帧 id 变了键自然失效。 */
const hoverCache = new Map<string, { result: string; type: string | null; error: string | null }>();
const HOVER_CACHE_MAX = 300;

/**
 * 求值一个悬停表达式。未暂停时返回 null（让其它 hover provider 正常显示）。
 * 失败把错误文本带回去，由 UI 决定是否显示——悬停失败不该弹全局错误条。
 */
export async function evaluateHover(
  expression: string,
): Promise<{ result: string; type: string | null; error: string | null } | null> {
  const target = active;
  const st = states[target];
  if (!st.paused || !st.frameId || !expression.trim()) return null;
  const key = `${target}:${st.frameId}:${expression}`;
  const cached = hoverCache.get(key);
  if (cached) return cached;
  try {
    const body = await debugEvaluate(target, expression, st.frameId, "hover");
    const hit = { ...formatResult(body), error: null };
    hoverCache.set(key, hit);
    if (hoverCache.size > HOVER_CACHE_MAX) {
      const oldest = hoverCache.keys().next().value;
      if (oldest !== undefined) hoverCache.delete(oldest);
    }
    return hit;
  } catch (e) {
    const miss = { result: "", type: null, error: errText(e) };
    hoverCache.set(key, miss);
    return miss;
  }
}

// ── 线程与异常 ─────────────────────────────────────────────────────────────
/** 切换当前线程并重新取栈（面板的线程列表）。 */
export async function selectThread(threadId: number): Promise<void> {
  const target = active;
  const st = states[target];
  if (!st.paused || threadId <= 0 || threadId === st.threadId) return;
  invalidateStop(target);
  setFor(target, {
    threadId,
    frames: [],
    frameId: null,
    scopes: [],
    scopeRead: { loading: true, loaded: false, error: null },
    variables: {},
    variableReads: {},
    exception: null,
  });
  await loadStack(target, threadId);
}

/** 手动刷新线程列表（JVM 线程随时在增删，事件不保证覆盖）。 */
export async function refreshThreadsNow(): Promise<void> {
  await refreshThreads(active);
}

async function loadExceptionInfo(target: DebugTarget, threadId: number): Promise<void> {
  const identity = captureStop(target);
  try {
    const info = await debugExceptionInfo(target, threadId);
    if (!isCurrentStop(target, identity)) return;
    setFor(target, {
      exception: {
        id: typeof info.exceptionId === "string" ? info.exceptionId : null,
        description: typeof info.description === "string" ? info.description : null,
        message: typeof info.details?.message === "string" ? info.details.message : null,
      },
    });
  } catch {
    // 适配器不支持 exceptionInfo 时保留 stopped 事件里的 text
  }
}

// ── 异常断点过滤器 ─────────────────────────────────────────────────────────
/** 把当前启用的过滤器下发给某个已附加的目标。 */
async function applyExceptionFilters(target: DebugTarget): Promise<void> {
  if (states[target].status.state !== "attached") return;
  try {
    await debugSetExceptionBreakpoints(target, enabledFilters);
  } catch {
    // 适配器不支持时不影响普通断点调试，用户主动切换时再报错
  }
}

/** 开/关一个异常断点过滤器（立即对两个已附加目标生效并落盘）。 */
export async function setExceptionFilter(filter: string, on: boolean): Promise<void> {
  const next = on
    ? Array.from(new Set([...enabledFilters, filter]))
    : enabledFilters.filter((f) => f !== filter);
  if (next.length === enabledFilters.length && next.every((f) => enabledFilters.includes(f))) return;
  enabledFilters = next;
  persistEnabledFilters();
  commit();
  const failures: string[] = [];
  await Promise.all(
    DEBUG_TARGETS.filter((t) => states[t].status.state === "attached").map(async (t) => {
      try {
        await debugSetExceptionBreakpoints(t, enabledFilters);
      } catch (e) {
        failures.push(`${debugTargetLabel(t)}：${errText(e)}`);
      }
    }),
  );
  if (failures.length > 0) setFor(active, { error: failures.join("；") });
}

async function refreshThreads(target: DebugTarget): Promise<DapThread[]> {
  if (states[target].status.state !== "attached") return [];
  const identity = captureStop(target);
  try {
    const list = (await debugThreads(target)).threads ?? [];
    if (isCurrentStop(target, identity)) setFor(target, { threads: list });
    return list;
  } catch {
    // 线程列表只服务「暂停」按钮；拿不到就把按钮留着禁用态
    return [];
  }
}

/**
 * 「挂起全部」的半边：停住后把其余线程逐一 pause，并记账。
 * 适配器默认 EVENT_THREAD 只停当前线程；这里用现成的 pause 请求补齐，
 * 不依赖适配器任何新能力（0.32.0 无 per-breakpoint suspend policy）。
 */
async function pauseOtherThreads(
  target: DebugTarget,
  stoppedThread: number | null,
  list: DapThread[],
  identity: DebugStopIdentity,
): Promise<void> {
  const seen = autoPaused[target];
  for (const t of list) {
    if (!isCurrentStop(target, identity)) return;
    if (t.id <= 0 || t.id === stoppedThread || seen.has(t.id)) continue;
    seen.add(t.id);
    try {
      await debugPause(target, t.id);
      if (!isCurrentStop(target, identity)) return;
    } catch {
      if (!isCurrentStop(target, identity)) return;
      // 线程可能已退出 / 正在 native 里停不下来：没挂成就不记账，恢复时也不去 continue 它
      seen.delete(t.id);
    }
  }
}

/** 「挂起全部」的另半边：继续/步进/断开时把账上的线程统一放行，否则它们还僵在暂停态。 */
async function resumeAutoPaused(target: DebugTarget): Promise<void> {
  const ids = [...autoPaused[target]];
  autoPaused[target].clear();
  for (const id of ids) {
    try {
      await debugContinue(target, id);
    } catch {
      // 线程可能已经没了：忽略
    }
  }
}

/** 每个目标各自计数：另一边的事件不该让这边的失败恢复失效。 */
const revisions: Record<DebugTarget, number> = { server: 0, client: 0, remote: 0 };

/** 「挂起全部」时被我们代为 pause 的线程：它们的 stopped 事件不切上下文，continued 时统一放行。 */
const autoPaused: Record<DebugTarget, Set<number>> = {
  server: new Set(),
  client: new Set(),
  remote: new Set(),
};

function targetOf(raw: unknown): DebugTarget {
  return raw === "client" || raw === "remote" ? raw : "server";
}

function onEvent(e: DebugEvent): void {
  const target = targetOf(e.target);
  if (["stopped", "continued", "terminated"].includes(e.event)) revisions[target]++;
  const body = e.body ?? {};
  switch (e.event) {
    case "stopped": {
      const threadId = num(body.threadId);
      // 自己代为 pause 出来的挂起不切上下文：用户还停在原来的断点上，别被后台线程抢走面板
      if (threadId !== null && states[target].paused && autoPaused[target].has(threadId)) break;
      const seq = states[target].stopSeq + 1;
      prepareDebugSourceNavigation(target, seq);
      const reason = typeof body.reason === "string" ? body.reason : null;
      const text =
        typeof body.text === "string"
          ? body.text
          : typeof body.description === "string"
            ? body.description
            : null;
      setFor(target, {
        ...idleFields(target),
        paused: true,
        threadId,
        stopSeq: seq,
        scopeRead: { loading: threadId !== null, loaded: threadId === null, error: null },
        error: null,
        stopReason: reason,
        stopText: text,
      });
      // 哪一边断住了就切到哪一边：两边可以同时暂停，不能停在另一边的旧栈上
      if (target !== active) selectDebugTarget(target);
      clearWatchResults();
      commit();
      const identity = captureStop(target);
      // Stopping clears the old stack and threads; request the new list even without a thread event.
      void refreshThreads(target).then((list) => {
        // 同一现场还没被新的 stopped 顶掉，才补挂起其余线程（完整停止身份守卫防串台）
        if (!suspendAll || !isCurrentStop(target, identity)) return;
        void pauseOtherThreads(target, threadId, list, identity);
      });
      if (threadId) {
        void loadStack(target, threadId);
        // 异常停靠：stopped 事件只有一句话，类型和消息要再问适配器
        if (reason === "exception") void loadExceptionInfo(target, threadId);
      }
      // The pause indicator still updates while a locked layout keeps the user's current tool.
      if (!getWorkbenchLayout().locked) setSession({ panelOpen: true, panelTab: "debug" });
      break;
    }
    case "continued":
    case "terminated":
      // 当前线程放行了，代为挂起的线程也要放行，否则它们僵在暂停态、程序看着像卡死
      void resumeAutoPaused(target);
      setFor(target, idleFields(target));
      // 另一边继续运行不该把这一边的监视结果清掉
      if (target === active) {
        clearWatchResults();
        commit();
      }
      break;
    case "breakpoint": {
      const b = body.breakpoint as { verified?: boolean; line?: number; source?: { path?: string } } | undefined;
      if (b?.source?.path && typeof b.line === "number") {
        applyBreakpointEvent(target, b.source.path, b.line, !!b.verified);
      }
      break;
    }
    case "usernotification": {
      // 适配器自己的诊断出口：条件/日志断点求值失败、条件结果不是 boolean……
      // condition/logMessage 是命中时才编译的（探针结论），运行时报错只从这来，
      // 不接的话用户看到的就是「莫名停住」或「日志断点没反应」——必须落到控制台。
      const message = typeof body.message === "string" ? body.message.trim() : "";
      if (message) {
        const level = typeof body.notificationType === "string" ? body.notificationType : "";
        const prefix = level === "ERROR" ? "【错误】" : level === "WARNING" ? "【警告】" : "";
        const entry: DebugConsoleEntry = {
          id: ++consoleSeq,
          expression: "适配器通知",
          result: null,
          type: null,
          error: `${prefix}${message}`,
          pending: false,
        };
        setFor(target, { console: [...states[target].console, entry].slice(-MAX_DEBUG_CONSOLE) });
      }
      break;
    }
    case "thread":
      void refreshThreads(target);
      break;
    default:
      break;
  }
}

let listening = false;

function applyStatus(s: DebugStatus): void {
  const target = targetOf(s.target);
  const wasAttached = states[target].status.state === "attached";
  const nowAttached = s.state === "attached";
  setFor(target, { status: s, ...(nowAttached ? {} : idleFields(target)) });
  if (nowAttached && !wasAttached) {
    void syncBreakpoints();
    void syncWatchpoints();
    void refreshThreads(target);
    // 异常断点属于「会话偏好」：每次附加都要重新告诉适配器
    void applyExceptionFilters(target);
  }
  if (!nowAttached && wasAttached) {
    resetBreakpointSync(target);
    resetWatchpointSync(target);
    // 会话结束：代为挂起的线程清单作废（进程都没了，继续发 continue 只会报错）
    autoPaused[target].clear();
    // 另一个目标还挂着就保留监视表达式；两边都断了才清。清结果也只清正在看的这一边。
    if (DEBUG_TARGETS.every((t) => states[t].status.state !== "attached")) watches = [];
    else if (target === active) clearWatchResults();
    // 会话结束后控制台历史没有上下文了（IDEA 同样清空控制台）
    setFor(target, { console: [] });
    commit();
  }
}

function ensureListeners(): void {
  if (listening) return;
  listening = true;
  // 非 Tauri 环境（单测 / 浏览器预览）没有事件桥：订阅失败不该冒成未处理拒绝
  void onDebugStatus(applyStatus).catch(() => {});
  void onDebugEvent(onEvent).catch(() => {});
  // 窗口重开/页面重挂时补一次真实状态：事件只覆盖变化，不覆盖「本来就是这样」
  for (const target of DEBUG_TARGETS) {
    void debugStatus(target)
      .then((s) => {
        const local = states[target].status.state;
        if (s.state === "attached" && local !== "attached") applyStatus(s);
        else if (s.state !== "attached" && local === "attached") applyStatus(s);
      })
      .catch(() => {
        // 后端不可用时保持 stopped：界面仍有「附加调试器」入口
      });
  }
  startBreakpointSync(() => DEBUG_TARGETS.filter((t) => states[t].status.state === "attached"));
  startWatchpointSync(() => DEBUG_TARGETS.filter((t) => states[t].status.state === "attached"));
}

export function useDebugSnapshot(): DebugSnapshot {
  const value = useSyncExternalStore(subscribe, getDebugSnapshot, getDebugSnapshot);
  useEffect(() => {
    ensureListeners();
  }, []);
  return value;
}

/** 切换面板正在看的目标。另一个目标的暂停现场原样保留。 */
export function selectDebugTarget(target: DebugTarget): void {
  if (target === active) return;
  active = target;
  clearWatchResults();
  commit();
  const st = states[target];
  if (st.paused && st.frameId) refreshWatches(target, st.frameId);
}

// ── 动作 ───────────────────────────────────────────────────────────────────
export async function attachDebugger(
  target: DebugTarget = active,
  endpoint?: RemoteEndpoint,
): Promise<void> {
  const st = states[target];
  if (st.status.state === "attached" || st.busy) return;
  if (target !== active) selectDebugTarget(target);
  setFor(target, { busy: "attach", error: null });
  try {
    const status = await debugStart(target, endpoint);
    setFor(target, { status, busy: null });
    if (status.state === "attached") {
      void syncBreakpoints();
      void syncWatchpoints();
      void refreshThreads(target);
      void applyExceptionFilters(target);
    }
  } catch (e) {
    setFor(target, { busy: null, error: errText(e) });
    throw e;
  }
}

export async function detachDebugger(target: DebugTarget = active): Promise<void> {
  const st = states[target];
  if (st.status.state !== "attached" || st.busy) return;
  setFor(target, { busy: "detach", error: null });
  try {
    await debugStop(target);
    setFor(target, { status: stoppedStatus(target), ...idleFields(target), busy: null, console: [] });
    resetBreakpointSync(target);
    resetWatchpointSync(target);
    if (DEBUG_TARGETS.every((t) => states[t].status.state !== "attached")) watches = [];
    else if (target === active) clearWatchResults();
    commit();
  } catch (e) {
    setFor(target, { busy: null, error: errText(e) });
    throw e;
  }
}

export async function resumeDebug(target: DebugTarget = active): Promise<void> {
  const previous = states[target];
  const revision = revisions[target];
  const threadId = previous.threadId;
  if (!previous.paused || !threadId) return;
  setFor(target, idleFields(target));
  clearWatchResults();
  commit();
  try {
    await debugContinue(target, threadId);
  } catch (e) {
    // 请求失败且没有新的调试事件时恢复暂停位置，保留可重试的按钮和上下文。
    const cur = states[target];
    if (revisions[target] === revision && cur.stopSeq === previous.stopSeq && cur.status.state === "attached") {
      restorePausedState(target, previous, errText(e));
    } else setFor(target, { error: errText(e) });
  }
}

export async function stepDebug(kind: Exclude<DebugAction, "resume">, target: DebugTarget = active): Promise<void> {
  const previous = states[target];
  const revision = revisions[target];
  const threadId = previous.threadId;
  if (!previous.paused || !threadId) return;
  // 先松开 paused：步过要等下一次 stopped 事件，界面不能在这期间一直显示「已暂停」
  setFor(target, idleFields(target));
  clearWatchResults();
  commit();
  try {
    await debugStep(target, threadId, kind);
  } catch (e) {
    // 请求失败且没有新的调试事件时恢复暂停位置，保留可重试的按钮和上下文。
    const cur = states[target];
    if (revisions[target] === revision && cur.stopSeq === previous.stopSeq && cur.status.state === "attached") {
      restorePausedState(target, previous, errText(e));
    } else setFor(target, { error: errText(e) });
  }
}

export async function pauseDebug(target: DebugTarget = active): Promise<void> {
  const st = states[target];
  const threadId = st.threadId ?? st.threads.find((t) => t.id > 0)?.id ?? null;
  if (!threadId) return;
  try {
    await debugPause(target, threadId);
  } catch (e) {
    setFor(target, { error: errText(e) });
  }
}

/** 当前行加/去断点（gutter 点击与 Ctrl+F8 共用）。 */
export function toggleBreakpointHere(path: string, line: number): "added" | "removed" {
  return toggleBreakpointAt(path, line);
}

/**
 * Drop Frame：从选中栈帧重新执行（适配器 popFrames + stepInto）。
 * 成功后的 stopped 事件会照常刷新栈与变量；失败（最底层帧等）把适配器
 * 的原话写进 error，界面直接显示。
 */
export async function dropFrame(frameId: number): Promise<void> {
  const target = active;
  const st = states[target];
  if (!st.paused || !frameId) return;
  try {
    await debugRestartFrame(target, frameId);
  } catch (e) {
    setFor(target, { error: errText(e) });
  }
}

/** 单测用：直接把快照摆到「暂停在某一帧」，不依赖事件桥。 */
export function __setDebugFrameForTest(frameId: number | null): void {
  invalidateVariableReads(active);
  set({ paused: frameId !== null, frameId, scopes: [], variables: {}, variableReads: {} });
}

/** 单测用：按适配器的原样投递一个调试事件（走 onEvent 同一路径）。 */
export function __emitDebugEventForTest(event: string, body: Record<string, unknown> | null, target: DebugTarget = "server"): void {
  onEvent({ target, event, body });
}

/** 单测用：摆目标的附加状态，走 applyStatus 同一条路径（事件才有线程列表可拉）。 */
export function __setDebugStatusForTest(target: DebugTarget, state: DebugState): void {
  applyStatus({ ...stoppedStatus(target), state });
}
