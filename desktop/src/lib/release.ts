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
  /** 上次提交选的是「按顺序发」。 */
  serial: boolean;
}

/** `id` 为空 = 新增；`secret` 为空 = 保留已保存的密钥。 */
export interface ReleaseEnvInput {
  id: string | null;
  name: string;
  url: string;
  user: string;
  secret: string | null;
}

export interface ReleaseRow {
  path: string;
  /** 「部署到」选的环境；`null` = 所有环境。 */
  envId: string | null;
  questionid: string;
  tester: string;
  note: string;
}

/** 一个环境的提交 / 重启结果。发出了重启的环境已加进重启等待，进度看 `release:wait` 事件。 */
export interface ReleaseEnvResult {
  envId: string;
  name: string;
  ok: boolean;
  /** 成功时是服务端的回复，失败时是错误详情。 */
  msg: string;
  /** 失败但单据可能已建好：除了连不上都算，服务端可能在建单之后的环节才失败。 */
  uncertain: boolean;
  artifacts?: import("./launch").Artifact[];
}

export const ALL_ENVS_LABEL = "所有环境";

export interface BillRow {
  crowno: string;
  files: string;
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
  /** 每个环境从发出重启起各自计时：按顺序发时后面的环境会晚加入。 */
  targets: { label: string; phase: WaitPhase; elapsedMs: number; doneMs: number | null }[];
  finished: boolean;
}

export const RELEASE_WAIT_EVENT = "release:wait";

/** 这次会发往哪些环境：有一行选了「所有环境」就是全部，否则是各行选中的，按设置里的顺序。 */
export function releaseTargets(envs: ReleaseEnv[], rows: ReleaseRow[]): ReleaseEnv[] {
  return envs.filter((e) => rows.some((r) => r.envId === null || r.envId === e.id));
}

/** 提交结果里一个环境一行。失败但单据可能已建好时，提醒先查最近发版再重发。 */
export function releaseResultLine(r: ReleaseEnvResult): string {
  if (r.ok) return `【${r.name}】${r.msg || "提交成功"}`;
  const failed = `【${r.name}】提交失败：${r.msg}`;
  return r.uncertain ? `${failed}（单据可能已建好，请先刷新最近发版再决定是否重发）` : failed;
}

export const releasePickZips = (directory: string | null) => invoke<string[]>("release_pick_zips", { directory });
export const releaseEnvs = () => invoke<ReleaseEnvs>("release_envs");
export const releaseEnvSave = (input: ReleaseEnvInput) => invoke<ReleaseEnvs>("release_env_save", { input });
export const releaseEnvDelete = (id: string) => invoke<ReleaseEnvs>("release_env_delete", { id });
export const releaseEnvTest = (input: ReleaseEnvInput) => invoke<string>("release_env_test", { input });
export const releaseSubmit = (memo: string, restart: boolean, serial: boolean, rows: ReleaseRow[]) =>
  invoke<ReleaseEnvResult[]>("release_submit", { memo, restart, serial, rows });
export const releaseRestart = (envIds: string[]) => invoke<ReleaseEnvResult[]>("release_restart", { envIds });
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

/** 提交对话框的新行：默认部署到所有环境；包名按「清单号_描述_日期.zip」命名时预填清单号。 */
export const newReleaseRow = (path: string): ReleaseRow => ({
  path,
  envId: null,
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

/** 等待横幅里一个环境的进度文字。 */
export function waitText(t: WaitEvent["targets"][number]): string {
  const time = (ms: number) => `${Math.floor(ms / 60000)} 分 ${Math.floor(ms / 1000) % 60} 秒`;
  switch (t.phase) {
    case "waiting": return `${t.label}：等待停止 ${time(t.elapsedMs)}`;
    case "down": return `${t.label}：已停止，等待启动 ${time(t.elapsedMs)}`;
    case "up": return `${t.label}用时 ${time(t.doneMs ?? t.elapsedMs)}`;
    case "notDown": return `${t.label} 2 分钟内没有停止，可能没有重启，请到服务器上确认`;
    case "timeout": return `${t.label}停止后 15 分钟内没有启动完成，请到服务器上确认`;
    case "cancelled": return `${t.label}：已停止等待`;
  }
}
