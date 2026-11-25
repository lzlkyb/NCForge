import { invoke, listen } from "./tauri";
import { trackOperation } from "./operations";
import { getSession } from "./workspaceSession";
import { withSvnWriteLock, getSvnWrite, type SvnWriteHandle } from "./svnWrite";
import { appErrorOf } from "./ipcError";

/**
 * 版本控制（SVN）的命令封装与纯函数。
 *
 * 后端错误统一编码成 `code|message`（见 `commands/svn_cmds.rs`）：
 * `auth` 要弹登录框、`conflict` 指向冲突处理、其余原样显示。
 */

export interface SvnInfo {
  repositoryRoot?: string;
  root: string;
  url: string;
  revision: number;
  host: string;
  user: string | null;
  hasPassword: boolean;
  /** `saved`（工作台自己存的）/ `svn-cache`（复用 Eclipse 的）/ `none`。 */
  credentialSource: string;
  bridgeAlive: boolean;
}

export type StatusLetter = "M" | "A" | "D" | "?" | "C" | "!" | "R" | "G" | "~";
export const svnStatusLabel: Record<StatusLetter, string> = {
  M: "修改", A: "新增", D: "删除", "?": "未跟踪", C: "冲突", "!": "缺失", R: "替换", G: "合并", "~": "受阻",
};

export interface ChangeItem {
  /** 所属工程（wc 根，不带 `\\?\` 前缀）。多工程下同名录目只有它能区分。 */
  root: string;
  path: string;
  rel: string;
  module: string;
  letter: StatusLetter;
  status: string;
  revision: number;
  isDir: boolean;
  /** 构建产物 / 冲突残留：列表默认隐藏，由界面开关决定显不显示（不在后端过滤）。 */
  ignored: boolean;
  /** 本地文件修改时间（毫秒 epoch）；读不到为 null（删除、缺失、权限）。 */
  mtimeMs?: number | null;
}

export interface ChangeGroup {
  /** 所属工程（wc 根）。多工程视图按「工程 → 模块」两级分组。 */
  root: string;
  module: string;
  items: ChangeItem[];
}

export interface ChangesView {
  groups: ChangeGroup[];
  shown: number;
  total: number;
  /** 被忽略规则挡掉的条数（构建产物、冲突残留）。 */
  ignored: number;
}

export interface StatusResult {
  changes: ChangesView;
  scanned: number;
  generatedAtMs: number;
  hasConflict: boolean;
  /** 仍然有效的已审标记（key = 小写 + 正斜杠的绝对路径）。 */
  reviewed: string[];
  /** 当前改动中，审查标记已失效的路径。 */
  reviewOutdated?: string[];
  /** 这一轮只重扫了脏模块，其余沿用上一轮结果。 */
  incremental: boolean;
  /** 这一轮实际扫了几个模块（一个模块都没脏时为 0）。 */
  modulesScanned: number;
  /** 本轮扫描的纪元（进程内自增）。流式单元事件带同一个号，前端据此丢弃旧扫描的残余。 */
  epoch: number;
}

export interface DiffResult {
  baseText: string;
  workingText: string;
  encoding: string;
  eol: string;
  baseEmpty: boolean;
  baseSize: number;
  workingSize: number;
  editable: boolean;
}

export interface LogEntry {
  revision: number;
  author: string;
  date: number;
  message: string;
}

export interface BlameLine {
  revision: number;
  author: string;
  date: number;
}

export interface CommitResult {
  revision: number;
  author: string;
  added: string[];
}

export interface UpdateResult {
  revision: number;
  added?: number | null;
  deleted?: number | null;
  modified?: number | null;
  skipped?: number | null;
}

export interface SvnRemoteChange {
  relativePath: string;
  repositoryPath: string;
  kind: "added" | "deleted" | "modified" | "replaced";
  baseRevision: number;
  directory: boolean;
  overlap: boolean;
}
export interface SvnRemoteStatus {
  revision: number;
  baseRevision: number;
  total: number;
  overlap: number;
  entries: SvnRemoteChange[];
}
export const svnRemoteStatus = (root: string) => trackOperation(
  { key: `svn.remote:${root}`, label: "检查 SVN 远端改动", scope: root, page: "svn", phase: "读取服务器改动清单" },
  () => invoke<SvnRemoteStatus>("svn_remote_status", { expectedRoot: root }),
  result => ({ state: "success", detail: `已核对 r${result.revision}，${result.total} 个路径需更新` }),
);

export interface ResolveResult {
  /** 冲突临时文件（.mine / .rN）的备份目录；没有可备份的文件时为 null。 */
  backupDir: string | null;
}

export interface RevertResult {
  count: number;
  /**
   * 备份目录（「后悔药在哪」）。多工程：一批撤销可能横跨多个工作副本，
   * 按各自的根备份；同根的目标仍然只有一个目录。
   */
  backupDirs: string[];
}

/** 撤销 / 冲突二选一留下的备份目录（工作副本旁边的 `.ncforge-<kind>-<毫秒>`）。 */
export interface BackupDir {
  name: string;
  path: string;
  kind: "revert" | "resolve";
  files: number;
  bytes: number;
  /** 目录名里的时间戳（毫秒）。 */
  atMs: number;
}

export interface HousekeepingInfo {
  /** 备份目录所在的目录（各工程工作副本的上一级，按工程顺序）。 */
  baseDirs: string[];
  backups: BackupDir[];
  totalBytes: number;
  reviewTotal: number;
  reviewValid: number;
  reviewStale: number;
}

export interface PurgeFailure {
  name: string;
  message: string;
}

export interface BackupPurgeResult {
  deleted: number;
  bytes: number;
  /** 逐个删时失败的条目：`deleted` 只统计成功的那些。 */
  failed: PurgeFailure[];
}

/**
 * 工作副本概况。`root` 给了就按那个工程问（必须还在导入清单里）；
 * 没给 = 主工程（会话根，旧行为）。
 */
export const svnInfo = (root?: string) =>
  invoke<SvnInfo>("svn_info", root ? { expectedRoot: root } : {});

export interface SvnFileCommit {
  path: string;
  repositoryRoot: string;
  host: string;
  author: string | null;
  revision: number | null;
  date: number | null;
}

export const svnFileCommits = (root: string, dir: string) =>
  invoke<SvnFileCommit[]>("svn_file_commits", { root, dir });
/**
 * 扫描改动。一次返回全部条目（构建产物带 `ignored` 标记），
 * 界面的「显示全部」开关只在本地过滤，不再重扫。
 *
 * `force` = 全量：提交预检、更新 / 提交 / 撤销之后的复核必须看到盘上的真实情况。
 * 默认走增量（后端只重扫 watcher 标记过的脏模块，一个没脏就直接给上次结果）。
 */
export const svnStatus = (force = false) => invoke<StatusResult>("svn_status", { force });
/**
 * 取单文件 BASE 基线：打开文件就调，是全流程最高频的动作。
 * 裸 invoke，不进 trackOperation——否则操作历史被刷屏，桥偶尔慢于 300ms 还会闪
 * 等待图标，`page:"svn"` 的「返回来源」还会把用户从代码面带去版本控制页（P1-10）。
 */
export const svnDiff = (path: string) => invoke<DiffResult>("svn_diff", { path });
/**
 * 提交。`root` = 目标工程根（wc 根，**必填**）：多工程下一批提交按归属根拆组，
 * 每组带着自己的根来（F8）。v2 之前这里读会话根，跨工程一批提交会被后端
 * 整批拒绝（SVN 不能跨工作副本）。
 */
export const svnCommit = (paths: string[], message: string, root: string, guard?: SvnWriteHandle) => {
  const snapshot = { paths: [...paths], message };
  return withSvnWriteLock(root, "commit", () => guard
    ? invoke<CommitResult>("svn_commit", { ...snapshot, expectedRoot: root })
    : trackOperation({ key: `svn.commit:${root}`, label: "提交 SVN 改动", scope: root, page: "svn", phase: "提交选中文件，等待服务器确认" }, () => invoke<CommitResult>("svn_commit", { ...snapshot, expectedRoot: root }), r => ({ state: "success", detail: `服务器已确认提交 r${r.revision}` })), guard);
};
export const svnUpdate = (root: string, revision?: number, guard?: SvnWriteHandle) => {
  return withSvnWriteLock(root, "update", () => trackOperation({ key: `svn.update:${root}`, label: "更新 SVN 工作副本", scope: root, page: "svn", phase: "更新文件，等待服务器返回" }, () => invoke<UpdateResult>("svn_update", { expectedRoot: root, ...(revision !== undefined ? { revision } : {}) }), r => ({ state: "success", detail: `已更新到 r${r.revision}，正在核对冲突` })), guard);
};
export const svnRevert = (paths: string[], recursive: boolean, root: string, guard?: SvnWriteHandle) => {
  const snapshot = [...paths];
  return withSvnWriteLock(root, "revert", () => trackOperation({ key: `svn.revert:${root}`, label: "撤销 SVN 本地改动", page: "svn", phase: "备份后恢复 BASE" }, () => invoke<RevertResult>("svn_revert", { paths: snapshot, recursive, expectedRoot: root }), r => ({ state: "success", detail: r.backupDirs.length > 0 ? `已撤销 ${r.count} 个；备份位于 ${r.backupDirs.join("、")}` : `已撤销 ${r.count} 个` })), guard);
};
export const svnResolve = (path: string, choice: "mine" | "theirs" | "base", root: string, guard?: SvnWriteHandle) => {
  return withSvnWriteLock(root, "resolve", () => trackOperation({ key: `svn.resolve:${root}:${path}`, label: "解决 SVN 冲突", scope: path, page: "svn", phase: "备份冲突文件并应用所选版本" }, () => invoke<ResolveResult>("svn_resolve", { path, choice, expectedRoot: root })), guard);
};
/**
 * 标记/取消「已审」。
 *
 * 版本未知（`revision <= 0`，代码面常态）时后端要自己发一次 `info` 查单文件 BASE 版本。
 * SVN 桥是单线程 readLine：commit/update 在飞时这条 info 会排在后面，等到
 * `T_NET`(90s) 超时——而 SVN 桥的超时语义是**杀掉整个 JVM**，那次提交就跟着断了。
 * 所以写操作在飞时先等它空闲；等不起就明说，让用户稍后再点，绝不硬发。
 * 取消标记（`reviewed = false`）后端不发桥请求，无需等待。
 */
export const svnReviewMark = (path: string, revision: number, reviewed: boolean) => {
  const root = getSession().root ?? "";
  const needsBridgeInfo = reviewed && revision <= 0;
  if (!root || !needsBridgeInfo || !getSvnWrite(root)) {
    return invoke<void>("svn_review_mark", { path, revision, reviewed });
  }
  return waitSvnWriteIdle(root).then(() => invoke<void>("svn_review_mark", { path, revision, reviewed }));
};

/** 轮询等写操作空闲。超过 `capMs` 仍没结束就 reject：此刻发 info 就是杀桥，宁可让用户再点一次。 */
function waitSvnWriteIdle(root: string, capMs = 60_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      if (!getSvnWrite(root)) { resolve(); return; }
      if (Date.now() - started >= capMs) {
        reject(new Error("工作副本正在提交/更新，标记要等它结束，请稍后再点"));
        return;
      }
      setTimeout(tick, 500);
    };
    tick();
  });
}
export const svnReviewPrune = () => trackOperation({ key: "svn.review.prune", label: "清理失效审查标记", page: "svn" }, () => invoke<number>("svn_review_prune"));
/** 维护面板的只读数据：备份目录盘点 + 审查标记统计。 */
export const svnHousekeeping = () => trackOperation({ key: `svn.housekeeping:${getSession().root}`, label: "盘点 SVN 备份", page: "svn" }, () => invoke<HousekeepingInfo>("svn_housekeeping"));
/** 按**目录名**删备份（后端校验名字与父目录，前端不传路径）。 */
export const svnBackupDelete = (names: string[]) =>
  trackOperation({ key: `svn.backup.purge:${getSession().root}`, label: "清理 SVN 备份", page: "svn" }, () => invoke<BackupPurgeResult>("svn_backup_delete", { names }), r => ({ state: r.failed.length ? "failed" : "success", detail: `删除 ${r.deleted} 个；${r.failed.length} 个未删除，详见维护面板` }));
export const svnAuthSet = (user: string, password: string) =>
  trackOperation({ key: "svn.auth", label: "验证 SVN 账号", errorDetail: () => "账号验证失败，请查看账号对话框", page: "svn", phase: "连接服务器验证并保存凭据" }, () => invoke<void>("svn_auth_set", { user, password }));

/**
 * 扫描进度：桥按一级目录推进，扫完一个模块推一次。
 *
 * `done`/`total` 是模块数（本次任务的范围；增量时只有变化的那几个），
 * `scanned` 是已回调的条目数。老版本桥只给 `scanned`，所以后三个可空。
 * 进度只是提示，丢了不影响结果，订阅失败也不必处理。
 */
export interface ScanProgress {
  scanned: number;
  done: number | null;
  total: number | null;
  module: string | null;
  /** 本次扫的是哪个工程（wc 根）。多工程扫描按根逐轮推进。 */
  root: string;
}

export const onSvnScanProgress = (handler: (p: ScanProgress) => void) =>
  listen<ScanProgress>("svn-scan-progress", (p) => handler(p));

/**
 * 流式上屏的单元事件：桥每扫完一个模块（根层或一个一级目录）推一次，
 * 带上该模块的条目——后端已经转成界面条目，前端直接显示，不必等整轮扫完。
 *
 * 与 `svn-scan-progress` 的关系：两条事件由同一次扫描按同样顺序推出，progress 管
 * 「扫到哪了」，unit 管「这些可以显示了」。单元事件丢了不影响最终结果（完整结论
 * 仍是 `svnStatus` 的返回值），只是那一模块要等到扫描结束才出现。
 */
export interface ScanUnit {
  /** 扫描纪元：与最终结果的 `epoch` 同号。比已应用的结果旧的事件一律丢弃。 */
  epoch: number;
  /** 刚扫完的模块（`""` = 工作副本根那一层）。 */
  module: string;
  /** 该模块所属的工程（wc 根）。两个工程可能有同名录目，只有它能区分。 */
  root: string;
  items: ChangeItem[];
}

export const onSvnScanUnit = (handler: (u: ScanUnit) => void) =>
  listen<ScanUnit>("svn-scan-unit", (u) => handler(u));

// ───────────────────────── 纯函数 ─────────────────────────

const KNOWN_CODES = new Set(["auth", "conflict", "wc", "timeout", "spawn", "other"]);

/**
 * 拆后端错误。约定：`code|message`，只认已知 code 前缀；
 * 不认识的（普通字符串错误）整体当消息，code 记 `other`。
 */
export function parseSvnError(e: unknown): { code: string; message: string } {
  const structured = appErrorOf(e);
  if (structured?.code.startsWith("svn.")) {
    return {code:structured.code.slice(4),message:structured.message};
  }
  const text = typeof e === "string" ? e : e instanceof Error ? e.message : String(e);
  const idx = text.indexOf("|");
  if (idx > 0) {
    const code = text.slice(0, idx);
    if (KNOWN_CODES.has(code)) {
      return { code, message: text.slice(idx + 1) };
    }
  }
  return { code: "other", message: text };
}

/** 与后端 `svn_review::key_of` 一致：小写 + 正斜杠，Windows 路径大小写不敏感。 */
export function keyOf(path: string): string {
  return path.replace(/\\/g, "/").toLowerCase();
}

/** 状态字母 → 语义色调（样式表按 data-st 上色）。 */
export function letterTone(letter: string): "mod" | "add" | "del" | "missing" | "conflict" | "untracked" {
  switch (letter) {
    case "M":
    case "G":
    case "R":
      return "mod";
    case "A":
      return "add";
    case "D":
      return "del";
    case "!":
      return "missing";
    case "C":
    case "~":
      return "conflict";
    default:
      return "untracked";
  }
}

/**
 * 这个条目能不能标「已审」。
 *
 * 三种不能：目录（没有文件内容）、冲突 C（要先解决才有内容可审）、已删除/缺失 D、!
 * （文件已经不在盘上，后端取 metadata 必然失败）。它们也确实没有入口——
 * 分母里算上它们，进度永远到不了 100%，用户没法判断是真没审完还是分母算错。
 */
export function isMarkable(it: ChangeItem): boolean {
  return !it.isDir && it.letter !== "C" && it.letter !== "D" && it.letter !== "!" && it.letter !== "~";
}

/**
 * 审查进度：只算「能标记已审」的文件（见 `isMarkable`）。
 * 未纳管的文件也要审——提交前同样得看。
 */
export function reviewProgress(
  view: ChangesView,
  reviewed: Set<string>,
): { done: number; total: number; percent: number } {
  let total = 0;
  let done = 0;
  for (const g of view.groups) {
    for (const it of g.items) {
      if (!isMarkable(it)) continue;
      total += 1;
      if (reviewed.has(keyOf(it.path))) done += 1;
    }
  }
  return { done, total, percent: total === 0 ? 0 : Math.round((done / total) * 100) };
}

/** 把后端给的已审 key 列表变成 Set。 */
export function reviewedSet(status: StatusResult | undefined): Set<string> {
  return new Set(status?.reviewed ?? []);
}

export type SortMode = "path" | "mtime";

/**
 * 排序：`path` 原样返回（后端已按路径排好），`mtime` 组内新的在上、
 * 模块组按「组内最新时间」降序。**纯本地**——切排序不能再扫一次后端（7.6 秒）。
 *
 * 取不到 `mtimeMs`（删除、缺失、权限）当 0 处理，与「很旧」一起排到最后，
 * 同刻的按路径兜底，保证顺序稳定。
 */
export function sortChanges(groups: ChangeGroup[], mode: SortMode): ChangeGroup[] {
  if (mode === "path") return groups;
  const at = (it: ChangeItem) => it.mtimeMs ?? 0;
  const newest = (g: ChangeGroup) => g.items.reduce((m, it) => Math.max(m, at(it)), 0);
  const out = groups.map((g) => ({
    ...g,
    items: [...g.items].sort((a, b) => at(b) - at(a) || a.rel.toLowerCase().localeCompare(b.rel.toLowerCase())),
  }));
  out.sort((a, b) => newest(b) - newest(a) || a.module.localeCompare(b.module));
  return out;
}

/**
 * 列表里的修改时间：5 分钟内「刚刚」、当天 `HH:mm`、昨天「昨天」、
 * 7 天内「N 天前」、更早 `MM-DD`（跨年带年份）。读不到给 `—`。
 *
 * 当天给时刻而不是「N 小时前」：`09:05` 比 `5 小时前`更能直接回答"什么时候改的"。
 * `now` 可注入：时钟偏差与「刚刚」的边界都得靠它单测。
 */
export function formatWhen(ms: number | null | undefined, now: number = Date.now()): string {
  if (!ms || ms <= 0) return "—";
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  const day = (t: number) => {
    const x = new Date(t);
    return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}`;
  };
  const diff = now - ms;
  // 时钟偏差（系统时间被改、文件来自未来）不显示「N 小时前」这种负数
  if (diff < 0) return day(now) === day(ms) ? `${p(d.getHours())}:${p(d.getMinutes())}` : `${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  if (diff < 5 * 60_000) return "刚刚";
  if (day(now) === day(ms)) return `${p(d.getHours())}:${p(d.getMinutes())}`;
  if (day(now - 86_400_000) === day(ms)) return "昨天";
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  return new Date(now).getFullYear() === d.getFullYear()
    ? `${p(d.getMonth() + 1)}-${p(d.getDate())}`
    : `${String(d.getFullYear()).slice(2)}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** `2026-10-19 17:15` 这种短格式；时间戳单位是毫秒。 */
export function formatRevTime(ms: number): string {
  if (!ms || ms <= 0) return "—";
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 提交说明首行（列表里只显示一行）。 */
export function firstLine(message: string): string {
  const line = message.split("\n").find((l) => l.trim().length > 0) ?? "";
  return line.trim();
}

/** 文件大小差：`1.2 KB`。 */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** 目录没被纳管时后端会报 wc 错误，界面上要能说人话。 */
export function friendlySvnError(e: unknown): string {
  const { code, message } = parseSvnError(e);
  switch (code) {
    case "auth":
      return "需要 SVN 账号密码：点右上角「账号」输一次，之后会记住";
    case "conflict":
      return message.includes("冲突") ? message : `有冲突未解决：${message}`;
    case "wc":
      return "这个路径不在 SVN 版本控制下（可能是新目录或工作副本外）";
    case "timeout":
      return "SVN 响应太慢，已中断。服务器不通或工作副本被别的程序锁着";
    case "spawn":
      return message;
    default:
      return message;
  }
}
