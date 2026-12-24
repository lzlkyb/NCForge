import { invoke, listen } from "./tauri";
import { appErrorOf } from "./ipcError";
import { friendlyError } from "./friendlyError";
import { baseName } from "./workspace";

/**
 * 发版服务连接器（Issue #2）。协议见 `docs/发版服务连接器-协议说明-2026-12-23.md`。
 * 密钥只在保存 / 测试连接时从前端发往后端，后端从不把密钥或密文回传。
 */
export interface ReleaseEnv {
  id: string;
  name: string;
  url: string;
  user: string;
  hasSecret: boolean;
}

export interface ReleaseEnvs {
  envs: ReleaseEnv[];
  active: string | null;
}

/** `id` 为空 = 新增；`secret` 为空 = 保留已保存的密钥。 */
export interface ReleaseEnvInput {
  id: string | null;
  name: string;
  url: string;
  user: string;
  secret: string | null;
}

/** 部署范围：1 两套系统 / 2 仅主系统 / 3 仅副系统（取值沿用服务端）。 */
export const SCOPES = [
  { value: 1, label: "两套系统" },
  { value: 2, label: "仅主系统" },
  { value: 3, label: "仅副系统" },
] as const;

/** 重启范围：`sx` 主系统 / `hh` 副系统，取值沿用服务端。 */
export const RESTART_TARGETS = [
  { value: "all", label: "两套系统" },
  { value: "sx", label: "仅主系统" },
  { value: "hh", label: "仅副系统" },
] as const;
export type RestartTarget = (typeof RESTART_TARGETS)[number]["value"];

export interface ReleaseRow {
  path: string;
  scope: number;
  questionid: string;
  tester: string;
  note: string;
}

export interface ReleaseOutcome {
  msg: string;
  /** 有值 = 已开始等待重启，进度看 `release:wait` 事件。 */
  waitRun: number | null;
}

export interface BillRow {
  crowno: string;
  files: string;
  scope: string;
  questionid: string;
  tester: string;
  state: string;
  failreason: string;
}

export interface Bill {
  vbillcode: string;
  time: string;
  status: string;
  memo: string;
  rows: BillRow[];
}

export type WaitPhase = "waiting" | "down" | "up" | "notDown" | "timeout" | "cancelled";

export interface WaitEvent {
  run: number;
  elapsedMs: number;
  targets: { label: string; phase: WaitPhase; doneMs: number | null }[];
  finished: boolean;
}

export const RELEASE_WAIT_EVENT = "release:wait";

/**
 * 环境下拉与「最近发版」选中项的回落：选中的环境已被删掉，就退回上次使用的环境，
 * 再不行取第一个。后端 `release_envs` 已经把失效的 active 过滤成 null，这里再兜一层，
 * 避免依赖缓存或旧数据时下拉出现空选中。
 */
export function resolveReleaseEnv(envs: ReleaseEnvs, picked?: string | null): string {
  const has = (id: string | null | undefined): id is string =>
    !!id && envs.envs.some((e) => e.id === id);
  if (has(picked)) return picked;
  if (has(envs.active)) return envs.active;
  return envs.envs[0]?.id ?? "";
}

export const releaseEnvs = () => invoke<ReleaseEnvs>("release_envs");
export const releaseEnvSave = (input: ReleaseEnvInput) => invoke<ReleaseEnvs>("release_env_save", { input });
export const releaseEnvDelete = (id: string) => invoke<ReleaseEnvs>("release_env_delete", { id });
export const releaseEnvTest = (input: ReleaseEnvInput) => invoke<string>("release_env_test", { input });
export const releaseSubmit = (envId: string, memo: string, restart: boolean, rows: ReleaseRow[]) =>
  invoke<ReleaseOutcome>("release_submit", { envId, memo, restart, rows });
export const releaseRestart = (envId: string, target: RestartTarget) =>
  invoke<ReleaseOutcome>("release_restart", { envId, target });
export const releaseRecent = (envId: string) => invoke<Bill[]>("release_recent", { envId });
export const releaseWaitCancel = () => invoke<void>("release_wait_cancel");
export const onReleaseWait = (handler: (e: WaitEvent) => void) => listen<WaitEvent>(RELEASE_WAIT_EVENT, handler);

/**
 * 发版服务的报错原样显示：后端的 `detail` 已经是中文（含服务端自己的 `msg`），
 * 走 `friendlyError` 会被截短，而服务端的提示往往就是定位问题的全部线索。
 */
export function releaseErrorText(e: unknown): string {
  const err = appErrorOf(e);
  if (!err) return friendlyError(e);
  return err.hint ? `${err.message}（${err.hint}）` : err.message;
}

/** 提交对话框的新行：默认两套系统；包名按「清单号_描述_日期.zip」命名时预填清单号。 */
export const newReleaseRow = (path: string): ReleaseRow => ({
  path,
  scope: 1,
  questionid: /^(\d+)_/.exec(baseName(path))?.[1] ?? "",
  tester: "",
  note: "",
});

/** 发版单状态的色调：按服务端返回的文字粗分，不认识的一律中性。 */
export function statusTone(text: string): "ok" | "bad" | "warn" | undefined {
  if (/失败|不通过|回滚/.test(text)) return "bad";
  if (/上线|成功/.test(text)) return "ok";
  if (/执行中|审批中|待审批/.test(text)) return "warn";
  return undefined;
}

/** 等待横幅里一个系统的进度文字。 */
export function waitText(t: WaitEvent["targets"][number], elapsedMs: number): string {
  const time = (ms: number) => `${Math.floor(ms / 60000)} 分 ${Math.floor(ms / 1000) % 60} 秒`;
  switch (t.phase) {
    case "waiting": return `${t.label}：等待停止 ${time(elapsedMs)}`;
    case "down": return `${t.label}：已停止，等待启动 ${time(elapsedMs)}`;
    case "up": return `${t.label}用时 ${time(t.doneMs ?? elapsedMs)}`;
    case "notDown": return `${t.label} 2 分钟内没有停止，可能没有重启，请到服务器上确认`;
    case "timeout": return `${t.label}停止后 15 分钟内没有启动完成，请到服务器上确认`;
    case "cancelled": return `${t.label}：已停止等待`;
  }
}
