import { invoke } from "./tauri";
import { inputLines, type JavaRunConfig } from "./javaRunConfig";
import { isSameRoot } from "./projectRoots";

/**
 * 启动配置库（`<工程根>/.ncforge/launches.json`）的前端侧。
 *
 * 三类目标与后端 `launch_config.rs` 的数据模型一一对应（内部标签 `kind`）：
 * middleware / client / java。**每个可选项都是「写了才覆盖」**——没写的项跟随
 * 全局配置，所以「不选任何配置」就是本工具此前一贯的行为。
 *
 * 这里只做「存取 + 派生」：真正起进程的是 server/client/javaRun 三条 IPC，
 * 启动配置把覆盖值递给它们（仅本次生效，不写回全局配置）。
 */

export type LaunchKind = "middleware" | "client" | "java";

export interface MiddlewareOptions {
  /** null = 跟随全局配置。 */
  heapMb: number | null;
  /** null = 默认名单（与 Eclipse 一致的 5 个）。 */
  hotwebs: string[] | null;
  debug: boolean;
  /**
   * 这一把加载哪个工程（绝对路径）。null = 跟随会话根（旧行为）。
   *
   * 对应 Eclipse 启动配置里的 **Project** 字段。只做形状校验，存在性与白名单在
   * 启动时校验（`launches.json` 跟着 SVN 走，同事机器上路径不同是常态）。
   */
  projectRoot: string | null;
  /** 追加的 -D 参数（Eclipse「VM arguments」里那部分）。空数组 = 不加。 */
  vmExtra: string[];
  /** 启动前按依赖顺序编译闭包。默认 false。 */
  compileBeforeStart: boolean;
}
export interface ClientOptions {
  heapMb: number | null;
  debug: boolean;
  /** 同 `MiddlewareOptions.projectRoot`；与中间件各自独立。 */
  projectRoot: string | null;
  compileBeforeStart: boolean;
}
export interface JavaOptions {
  path: string;
  mode: "main" | "test";
  classes: string[];
  args: string[];
  extraClasspath: string[];
  debug: boolean;
  coverage: boolean;
}

export type LaunchTarget =
  | ({ kind: "middleware" } & MiddlewareOptions)
  | ({ kind: "client" } & ClientOptions)
  | ({ kind: "java" } & JavaOptions);

export interface LaunchConfig {
  /** 空串 = 新建（保存时后端分配）。 */
  id: string;
  name: string;
  target: LaunchTarget;
}

export interface LaunchConfigList {
  configs: LaunchConfig[];
  /** 读取时跳过/降级的条目说明；为空表示一切正常。 */
  notes: string[];
  /**
   * `save` / `duplicate` 入库后的那条 id；`list` / `delete` 恒为 null。
   *
   * 有它就够，不用再拿前后列表做差集——缓存还没预热时旧列表是空的，
   * 差集会把列表里第一条老配置当成「新建的」。
   */
  savedId: string | null;
  /** 这份列表属于哪个工程根（v2 F16）。`null` = 还没有工作区。 */
  root?: string | null;
}

/**
 * 递给启动命令的覆盖值。缺省/undefined = 用全局配置。
 *
 * `debug` 与堆、web 应用名单同权：选中的配置说带调试，启动与「开始开发」流程
 * 就必须带 JDWP。曾经这里只有堆与名单，debug 在覆盖链上被整条丢掉——下拉显示
 * 「调试」配置而真起进程不带 JDWP（界面承诺 ≠ 真实启动）。
 */
export interface MiddlewareOverrides {
  heapMb?: number | null;
  hotwebs?: string[] | null;
  debug?: boolean;
  /** 本次启动加载的工程（绝对路径）。null/undefined = 跟随会话根。 */
  projectRoot?: string | null;
  /** 追加的 -D 参数。undefined = 不加。 */
  vmExtra?: string[];
  /** 启动前编译闭包。 */
  compileBeforeStart?: boolean;
}
export interface ClientOverrides {
  heapMb?: number | null;
  debug?: boolean;
  projectRoot?: string | null;
  compileBeforeStart?: boolean;
}

// v2 F16：四个命令都带**目标工程根**——`launches.json` 按工程存，不传就等于让后端
// 猜（会话根），导入工程就会读写到别人的配置。`undefined` 交给后端回落会话根（旧行为）。
const rootArg = (root?: string | null) => ({ root: root ?? null });

export const listLaunchConfigs = (root?: string | null) =>
  invoke<LaunchConfigList>("launch_config_list", rootArg(root));
export const saveLaunchConfig = (config: LaunchConfig, root?: string | null) =>
  invoke<LaunchConfigList>("launch_config_save", { config, ...rootArg(root) });
export const deleteLaunchConfig = (id: string, root?: string | null) =>
  invoke<LaunchConfigList>("launch_config_delete", { id, ...rootArg(root) });
export const duplicateLaunchConfig = (id: string, root?: string | null) =>
  invoke<LaunchConfigList>("launch_config_duplicate", { id, ...rootArg(root) });

/**
 * 核对列表回声的工程根与请求的一致（v2 F16 契约）。
 *
 * 后端在返回体里带了 `root`：读 A 却拿到 B 的清单（缓存键错、参数在半路丢了、
 * 后端回落会话根）时，界面会把**别的工程**的配置显示成这个工程的——用户照着它
 * 起进程，启动的是另一套参数，而且看不出任何异常。宁可报一条明确的错。
 *
 * 请求没带根（旧调用点）或返回没有根（还没有工作区）时无从核对，原样放行。
 */
export function checkListRoot(
  requested: string | null | undefined,
  list: LaunchConfigList,
): LaunchConfigList {
  if (!requested || !list.root) return list;
  if (!isSameRoot(requested, list.root)) {
    throw new Error(`启动配置读取错位：请求 ${requested}，拿到 ${list.root}`);
  }
  return list;
}

export const LAUNCH_KIND_LABELS: Record<LaunchKind, string> = { middleware: "中间件", client: "客户端", java: "Java 运行" };

export const launchConfigsOf = (list: LaunchConfigList | undefined, kind: LaunchKind): LaunchConfig[] =>
  (list?.configs ?? []).filter(config => config.target.kind === kind);

/** 工程根的末级目录名（Eclipse 里 Project 字段显示的就是它）。 */
export function projectLabelOf(root: string | null | undefined): string | null {
  if (!root) return null;
  const parts = root.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts[parts.length - 1] ?? root;
}

/**
 * 下拉框里的一行摘要：让人不点开就知道这条配置会怎么起。
 *
 * 工程名放第一位：两条只差工程的配置（`newar_Server` / `EyePortal_Server`）如果
 * 摘要里看不出工程，下拉里就是两行一模一样的东西——而它们加载的类路径完全不同。
 */
export function launchSummary(config: LaunchConfig): string {
  const t = config.target;
  if (t.kind === "middleware") {
    const parts = [projectLabelOf(t.projectRoot) ?? "当前工程"];
    parts.push(t.heapMb ? `${Math.round(t.heapMb / 1024)}G` : "堆随全局");
    parts.push(t.hotwebs ? `${t.hotwebs.length} 个 web 应用` : "web 应用随全局");
    if (t.debug) parts.push("调试");
    if (t.vmExtra.length > 0) parts.push(`${t.vmExtra.length} 个 -D`);
    if (t.compileBeforeStart) parts.push("启动前编译");
    return parts.join(" · ");
  }
  if (t.kind === "client") {
    const parts = [projectLabelOf(t.projectRoot) ?? "当前工程"];
    parts.push(t.heapMb ? `${Math.round(t.heapMb / 1024)}G` : "堆随全局");
    parts.push(t.debug ? "调试" : "无调试");
    if (t.compileBeforeStart) parts.push("启动前编译");
    return parts.join(" · ");
  }
  const count = t.classes.length;
  return `${t.mode === "test" ? "JUnit" : "main"} · ${count} 个目标${t.debug ? " · 调试" : ""}${t.coverage ? " · 覆盖率" : ""}`;
}

/** 「保存为配置」用的空模板（id 留空，后端分配）。 */
export function emptyLaunchConfig(kind: LaunchKind, name: string): LaunchConfig {
  const target: LaunchTarget =
    kind === "middleware"
      ? {
          kind: "middleware", heapMb: null, hotwebs: null, debug: false,
          projectRoot: null, vmExtra: [], compileBeforeStart: false,
        }
      : kind === "client"
        ? { kind: "client", heapMb: null, debug: false, projectRoot: null, compileBeforeStart: false }
        : { kind: "java", path: "", mode: "main", classes: [], args: [], extraClasspath: [], debug: false, coverage: false };
  return { id: "", name, target };
}

/** 选中的中间件配置 → 启动覆盖值。null = 「默认」（不覆盖）。 */
export function middlewareOverridesOf(config: LaunchConfig | null): MiddlewareOverrides | undefined {
  if (!config || config.target.kind !== "middleware") return undefined;
  const t = config.target;
  return {
    heapMb: t.heapMb,
    hotwebs: t.hotwebs,
    debug: t.debug,
    projectRoot: t.projectRoot,
    vmExtra: t.vmExtra,
    compileBeforeStart: t.compileBeforeStart,
  };
}

export function clientOverridesOf(config: LaunchConfig | null): ClientOverrides | undefined {
  if (!config || config.target.kind !== "client") return undefined;
  const t = config.target;
  return {
    heapMb: t.heapMb,
    debug: t.debug,
    projectRoot: t.projectRoot,
    compileBeforeStart: t.compileBeforeStart,
  };
}

/**
 * 「保存为配置」快照里的堆覆盖值（2026-11-22 上线就绪审计 P2-3）：
 * 选中配置取其自身的 heapMb（null = 跟随全局，照搬覆盖关系），没选中存 null。
 *
 * 🔴 不取服务状态里的**生效堆**：没选配置时生效堆就是全局默认，存进去会把默认
 *    固化成显式覆盖——以后全局调整，这份配置仍按旧值起。hotwebs 的 sameSet 是
 *    同款规则：与默认一致时不覆盖，才能跟着默认走。选中配置自身有显式值时，
 *    由配置自己的 heapMb 原样延续。
 */
export function snapshotHeapOverride(selected: LaunchConfig | null): number | null {
  if (selected?.target.kind === "middleware" || selected?.target.kind === "client") {
    return selected.target.heapMb;
  }
  return null;
}

/** Java 运行配置 ↔ 运行面板的文本态配置。 */
export function javaOptionsToRunConfig(t: Extract<LaunchTarget, { kind: "java" }>): JavaRunConfig {
  return { path: t.path, mode: t.mode, classes: t.classes.join("\n"), args: t.args.join("\n"), extraClasspath: t.extraClasspath.join("\n") };
}

export function runConfigToJavaOptions(config: JavaRunConfig, debug: boolean, coverage: boolean): Extract<LaunchTarget, { kind: "java" }> {
  return {
    kind: "java",
    path: config.path.trim(),
    mode: config.mode,
    classes: inputLines(config.classes).map(line => line.trim()),
    args: inputLines(config.args).map(line => line.trim()),
    extraClasspath: inputLines(config.extraClasspath).map(line => line.trim()),
    debug,
    coverage,
  };
}
