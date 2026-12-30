import { invoke } from "./tauri";
import { trackOperation } from "./operations";
import type { LinkedOverride } from "./linkedProjects";
import type { DbConnConfig, FtpConflict, FtpServer, ReleaseEnvConfig, ShadowMode } from "./bindings.generated";

/** 一条导入的工程（与 Rust `config::ProjectMemberConfig` 一一对应）。 */
export interface ProjectMember {
  name: string;
  path: string;
}

/**
 * 应用配置（与 Rust `config::AppConfig` 一一对应）。
 *
 * **字段名是 Rust 的 snake_case，不是 camelCase**：`AppConfig` 没有
 * `#[serde(rename_all)]`，序列化出来就是 `autostart_enabled`。
 * 以前这里用 camelCase 读，读到的永远是 undefined —— 开关每次打开设置页都显示
 * 关闭；写回时又漏掉真正的字段，改了等于没改。
 * 新增字段时两边一起改，并且**写配置只用 `patchConfig` 提交要改的字段**（见下）。
 */
export interface AppConfig {
  autostart_enabled: boolean;
  workspace_root: string | null;
  nc_home: string | null;
  /** 中间件堆上限（MB）；null = 默认 4G。改它走 `server_heap_set`，不要走 patchConfig。 */
  server_heap_mb: number | null;
  /**
   * 启动时挂载的 web 应用（`hotwebs/` 目录名）；null = 默认名单（与 Eclipse 一致）。
   * 改它走 `hotwebs_set`（要校验目录存在），不要走 patchConfig。
   */
  hotwebs: string[] | null;
  /** 代码智能总开关 / 打开新模块时自动启动 / jdt.ls 内存上限（MB，null = 默认 1024）。改它们走 `langConfigSet`。 */
  lang_enabled: boolean;
  lang_auto_start: boolean;
  lang_xmx_mb: number | null;
  /**
   * 影子工程形态：`flat` = 一个实例覆盖全工作区（默认）；`single` = 只挂当前模块（回滚路径）。
   * 改了不会动正在跑的实例，下次拉起生效。
   */
  lang_shadow_mode: ShadowMode;
  /**
   * 精确解析（常驻 binding resolver）开关，默认关。关掉时 `lang_binding_resolve`
   * 直接回空，跳转链路与之前逐字节一致。
   */
  lang_binding_resolver: boolean;
  /** Eclipse formatter XML 的本地路径（团队统一风格）；null = jdt.ls 内置默认。 */
  lang_formatter_xml: string | null;
  /**
   * 多工程覆盖表（停用 / 排前 / 追加目录）。
   *
   * 字段名同样是 snake_case；**条目内**是 `action/target/dir` 几个单词，两边写法一致。
   * 改它走 `setLinkedOverrides`（整表替换），不要用 `patchConfig`——`ConfigPatch`
   * 只放设置页自己拥有的单值字段，整表进来的话一次误传就把用户手写的覆盖清空了。
   */
  linked_overrides: LinkedOverride[];
  /**
   * 多工程显示的工作区目录（工程根平级存放的那个目录）。
   * `null` = 用当前工程根的父目录。与 Rust `AppConfig` 同名字段一一对应。
   *
   * 🔴 刻意不进配置导入导出（`config_io::ExportableConfig`）：机器本地的目录布局，
   * 导到别的机器只会指向不存在的路径。
   */
  workspace_dir: string | null;
  /**
   * 多工程树要显示的工程（存目录名）；`null` = 显示全部候选。
   * 匹配不到的名字当作没配过（工程改名/换盘后不静默失效）。
   */
  project_working_set: string[] | null;
  /**
   * 用户**显式导入**工作区的工程（v2，2026-11-24 拍板：不自动扫目录、不提示导入）。
   * `null` = 未初始化（树顶只有主工程兜底行 + 常驻「导入工程…」入口）；
   * 数组 = 用户的导入顺序，树顶 / 搜索 / 读写白名单 / SVN / 元数据索引同一份。
   *
   * 改它走 `saveProjectMembers`（整表替换 + 去重校验），不要用 `patchConfig`。
   * 🔴 同 `workspace_dir`：机器本地目录布局，刻意不进配置导入导出。
   */
  project_members: ProjectMember[] | null;
  /** 编译/启动前自动把工程 `META-INF` 元数据投送到 NCHOME（默认开）。 */
  deploy_on_start: boolean;
  /** 启动中间件时挂上热替换 agent（默认开，下次启动生效）。界面开关在设置 → 任务 → 热替换。 */
  hotswap_enabled: boolean;
  /** 编译成功后自动推送热替换（默认开）；关闭时只攒待推列表。 */
  hotswap_auto: boolean;
  /** 保存 `.java` 后自动编译该文件（默认开）。只编这一个文件，不编整模块。 */
  auto_compile: boolean;
  /** 单文件编译后空闲一段时间，再跑一次模块级增量（补上签名变更的引用方，默认开）。 */
  auto_compile_incremental: boolean;
  /** 工作区外的 `.java` 被其他程序改动时也自动编译（默认开）。 */
  auto_compile_external: boolean;
  /** 编译判定用监听脏集只查改动文件，跳过未改动文件的全模块扫描（默认开）；监听溢出/出错自动回落全扫。 */
  incremental_stat: boolean;
  /** 首次编译（无清单）时采纳「比源码新」的已有 class，只建清单不重编（默认开）；缺对应新 class 整模块回落全量。 */
  adopt_existing: boolean;
  /** 打开工作区时后台预热类索引（默认开）。 */
  prewarm_index: boolean;
  /** 复用常驻 ecj JVM（默认开）。关掉 = 每次编译单独起进程，慢但内存最低。 */
  persistent_worker: boolean;
  /** 独立模块并行构建的上限（1 = 串行，默认 2，后端夹在 1~4）。 */
  build_parallel: number;
  /**
   * 客户端（`JStarter`）堆上限（MB）；null = 默认 768。
   * 与中间件的 `server_heap_mb` 分开存：客户端只画 Swing 界面，跟着 4G 走纯属浪费。
   */
  client_heap_mb: number | null;
  /**
   * SVN 用户名与口令。
   *
   * `svn_password_dpapi` 在出口被 `AppConfig::redacted()` 抹成占位字符串
   * （`«dpapi-密文不过桥»`），可以安全地声明在类型里——它代表「存过没有」，
   * 不是口令本身。
   */
  svn_user: string | null;
  svn_password_dpapi: string | null;
  /** 补丁输出目录 / 编译产物根。null = 由 `patch_defaults` 自动推导。 */
  patch_out_dir: string | null;
  patch_out_root: string | null;
  /** 数据库连接的旧版单值覆盖与 `prop.xml` 自动导入的结果（见 `db_conns`）。 */
  db_url: string | null;
  db_user: string | null;
  db_password_dpapi: string | null;
  /**
   * 数据库页的连接列表。
   *
   * `passwordDpapi` 同样是脱敏后的占位值（`redacted()` 连 `db_conns` 一起抹）。
   * 字段名是 camelCase：`DbConnConfig` 带 `#[serde(rename_all = "camelCase")]`，
   * 与 `AppConfig` 自己的 snake_case 不是同一套——这是**故意的**，别统一。
   */
  db_conns: DbConnConfig[];
  /** 最近一次在数据库页用过的连接 id（表结构缓存、悬停卡片都按它取）。 */
  db_active: string | null;
  /** 连接列表是否已初始化过（迁移旧配置 + 自动导入 `prop.xml` 只做一次）。 */
  db_conns_init: boolean;
  /** 发版服务连接器的环境；`secretDpapi` 是脱敏后的占位值。前端用 `release_envs` 命令取，不读这里。 */
  release_envs: ReleaseEnvConfig[];
  release_send_serial: boolean;
  /** FTP 页的环境；`passwordDpapi` 是脱敏后的占位值。前端用 `ftp_servers` 命令取，不读这里。 */
  ftp_servers: FtpServer[];
  ftp_conflict: FtpConflict;
}

/** 代码智能设置的局部更新。`lang_xmx_mb: 0` = 恢复默认；越界（512~4096 之外）后端会明确报错。 */
export interface LangConfigPatch {
  lang_enabled?: boolean;
  lang_auto_start?: boolean;
  lang_xmx_mb?: number;
  /** `flat` / `single`。改了下次拉起生效（要立刻生效就先 `langStop` 再启动）。 */
  lang_shadow_mode?: ShadowMode;
  /** 精确解析开关。改了立即生效（后端下一条查询就按新值答）。 */
  lang_binding_resolver?: boolean;
  /** Eclipse formatter XML 路径。空串 = 清除；改了下次拉起语言服务生效。 */
  lang_formatter_xml?: string;
}

export const langConfigSet = (patch: LangConfigPatch) =>
  trackOperation({ key: "settings.lang", label: "保存代码智能设置", page: "settings" }, () => invoke<AppConfig>("lang_config_set", { patch }));

/** 重新生成影子工程（停掉 → 清缓存 → 重新拉起当前模块）。 */
export const langRegenerate = () => trackOperation({ key: "lang.regenerate", label: "重新生成影子工程", page: "files", phase: "停止服务、清理缓存并重新生成" }, () => invoke<unknown>("lang_regenerate"), () => ({ state: "success", detail: "工程已重新生成；代码智能索引继续准备" }));

/**
 * 可局部更新的设置项（Rust `commands::system::ConfigPatch`）。
 *
 * 只放「设置页自己拥有、且不需要额外校验」的字段。NC home / 工作区 / 堆上限各有专用
 * 命令（要探测目录、要在越界时明确报错），别往这里加。
 */
export interface ConfigPatch {
  autostart_enabled?: boolean;
  deploy_on_start?: boolean;
  auto_compile?: boolean;
  auto_compile_incremental?: boolean;
  auto_compile_external?: boolean;
  incremental_stat?: boolean;
  adopt_existing?: boolean;
  prewarm_index?: boolean;
  persistent_worker?: boolean;
  build_parallel?: number;
  hotswap_enabled?: boolean;
  hotswap_auto?: boolean;
}

export const getConfig = () => invoke<AppConfig>("get_config");

/**
 * 自动编译几个开关的进程内缓存。
 *
 * 保存是高频动作，每次 Ctrl+S 都发一次 `get_config` 不值得；这些开关只在设置页
 * 变（那里写完会调 `remember*`），所以缓存一份就够。三个开关共用一次 `get_config`，
 * 避免首轮保存连发三次 IPC。
 * 读不到配置时按默认（开）走——真正的兜底在 `compile_file` 那侧，多编一次不会坏事。
 */
interface BuildFlags {
  autoCompile: boolean;
  autoIncremental: boolean;
  autoExternal: boolean;
}

const DEFAULT_FLAGS: BuildFlags = {
  autoCompile: true,
  autoIncremental: true,
  autoExternal: true,
};
let flags: BuildFlags | null = null;
let flagsPromise: Promise<BuildFlags> | null = null;

function flagsFrom(c: AppConfig): BuildFlags {
  return {
    autoCompile: c.auto_compile ?? true,
    autoIncremental: c.auto_compile_incremental ?? true,
    autoExternal: c.auto_compile_external ?? true,
  };
}

async function loadFlags(): Promise<BuildFlags> {
  if (flags) return flags;
  if (!flagsPromise) {
    flagsPromise = getConfig()
      .then((c) => (flags = flagsFrom(c)))
      .catch(() => (flags = { ...DEFAULT_FLAGS }));
  }
  return flagsPromise;
}

export async function isAutoCompileEnabled(): Promise<boolean> {
  return (await loadFlags()).autoCompile;
}

/** 单文件编译后是否要再跑模块级增量。 */
export const isAutoIncrementalEnabled = async () => (await loadFlags()).autoIncremental;

/** 工作区外的 `.java` 改动是否也要触发自动编译。 */
export const isAutoExternalEnabled = async () => (await loadFlags()).autoExternal;

/** 同步读开关缓存；还没读过配置时按默认（开）处理，与 `isAutoCompileEnabled` 一致。
 *
 * 给「保存成功要不要弹提示」这种同步路径用：那里不能为了一个 UI 决定去 await
 * 一次 IPC，而开关本来就有缓存。
 */
export function autoCompileCached(): boolean {
  return flags?.autoCompile ?? true;
}

/** 文件监听回调里不能 await：外部改动是否编译用同步缓存判断。 */
export function autoExternalCached(): boolean {
  return flags?.autoExternal ?? true;
}

function remember(patch: Partial<BuildFlags>) {
  flags = { ...(flags ?? DEFAULT_FLAGS), ...patch };
}

/** 设置页改完开关时同步缓存（否则要重启才生效）。 */
export function rememberAutoCompile(on: boolean) {
  remember({ autoCompile: on });
}

export function rememberAutoIncremental(on: boolean) {
  remember({ autoIncremental: on });
}

export function rememberAutoExternal(on: boolean) {
  remember({ autoExternal: on });
}

/**
 * 只提交要改的字段，返回改完的**完整配置**（可直接回填表单）。
 *
 * 为什么不是「整份 AppConfig 回写」：那要先 get、合并、再整份写，中间任何一次别的写入
 * 都会被覆盖；而且字段名写错一个字母时 serde 会忽略未知字段、回落成整份默认配置，
 * 把工作区 / NC home / 堆上限一起清空却返回成功。局部更新没有这两个失败模式。
 */
export const patchConfig = (patch: ConfigPatch) => trackOperation({ key: "settings.config", label: "保存工作台设置", page: "settings" }, () => invoke<AppConfig>("patch_config", { patch }));
