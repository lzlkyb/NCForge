import { createSessionStore } from "./sessionStore";
import type { LaunchConfig } from "./launchConfigs";

/**
 * 「下次启动带不带调试」的生效解析与「本次会话临时覆盖」。
 *
 * 与 `debugSession.ts`（DAP 会话镜像）不是一回事：那个管「现在附加着的调试器」，
 * 这个管「下次启动要不要带 JDWP」。
 *
 * 旧实现把「选中的配置说要调试」**同步进组件 state**（`syncDebugFromConfig`，
 * 唯一调用点是下拉选中的那一刻）。同步本身于是成了必须每一步都不丢的状态：
 * 切 tab 回来整棵卸载，组件 state 重置为偏好值，而下拉还显示着「调试」配置
 * ——启动就不带 JDWP。选中项却活在模块级 store 里活着，两边寿命不一致，
 * 界面承诺与真实启动必然分叉。删除选中项时同样漏同步（复选框还勾着）。
 *
 * 现在改成**当场解析**，没有任何「同步」步骤可丢：
 *   ① 用户手动勾选（本会话内临时，见 `DebugManual`）
 *   ② 选中的启动配置（按目标类型取）
 *   ③ 长期偏好（localStorage）
 *
 * `DebugManual` 带 `key`（生效那一刻的选中态：配置 id，空串 = 「默认」）：
 * 选中态一变，上一次的临时覆盖自动作废——不需要在选中、删除、切工程的每条
 * 路径上各写一遍清除，也就没有「漏清一条」的失效模式。
 */
export interface DebugManual {
  /** 覆盖生效时的选中态；换选中态即作废。 */
  key: string;
  value: boolean;
}
export interface DebugModeSessionState {
  middleware: DebugManual | null;
  client: DebugManual | null;
}
export type DebugKind = "middleware" | "client";

export const debugModeSessionStore = createSessionStore<DebugModeSessionState>({ middleware: null, client: null });

/** 选中态的稳定键：配置 id；「默认」/没解析到 = 空串。 */
export const debugSelectionKey = (config: LaunchConfig | null): string => config?.id ?? "";

/**
 * 解析生效的调试开关。
 *
 * 手动覆盖只在**同一个选中态**内有效（key 相等）；配置按目标类型取，类型不符
 * 当作没选；都没有才落到用户偏好。
 */
export function resolveDebug(kind: DebugKind, config: LaunchConfig | null, manual: DebugManual | null, pref: boolean): boolean {
  if (manual && manual.key === debugSelectionKey(config)) return manual.value;
  if (config && config.target.kind === kind) return config.target.debug;
  return pref;
}

/**
 * 记一次手动勾选（只进会话 store，不碰偏好）。
 *
 * 偏好由调用方写：勾选框同时是「不选配置时」的偏好编辑器，沿用既有纪律；
 * 配置选中期间的手动勾选是临时偏离，不该把配置的值固化成长期偏好。
 */
export function setDebugManual(kind: DebugKind, key: string, on: boolean): void {
  debugModeSessionStore.set(kind === "middleware" ? { middleware: { key, value: on } } : { client: { key, value: on } });
}
