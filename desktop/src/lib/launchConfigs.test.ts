import { describe, expect, it } from "vitest";
import {
  checkListWorkspace,
  clientOverridesOf,
  emptyLaunchConfig,
  javaOptionsToRunConfig,
  launchConfigsOf,
  launchSummary,
  middlewareOverridesOf,
  runConfigToJavaOptions,
  snapshotHeapOverride,
  type LaunchConfig,
  type LaunchConfigList,
  type LaunchTarget,
} from "./launchConfigs";

type JavaTarget = Extract<LaunchTarget, { kind: "java" }>;

type MwTarget = Extract<LaunchConfig["target"], { kind: "middleware" }>;
type ClientTarget = Extract<LaunchConfig["target"], { kind: "client" }>;

// 逐字段给默认值而不是 `...over` 展开：`Partial<T>` 展开后每个字段都变成
// `| undefined`，而 `MiddlewareOptions.projectRoot` 是必填的 `string | null`，
// 组装出来的 target 就不再是合法 `LaunchTarget`。
const middleware = (over: Partial<MwTarget> = {}): LaunchConfig => ({
  id: "lc-1", name: "中间件 8G",
  target: {
    kind: "middleware",
    heapMb: over.heapMb ?? null,
    hotwebs: over.hotwebs ?? null,
    debug: over.debug ?? false,
    projectRoot: over.projectRoot ?? null,
    vmExtra: over.vmExtra ?? [],
    compileBeforeStart: over.compileBeforeStart ?? false,
  },
});

const client = (over: Partial<ClientTarget> = {}): LaunchConfig => ({
  id: "lc-2", name: "客户端",
  target: {
    kind: "client",
    heapMb: over.heapMb ?? null,
    debug: over.debug ?? false,
    projectRoot: over.projectRoot ?? null,
    compileBeforeStart: over.compileBeforeStart ?? false,
  },
});

const java = (over: Partial<Extract<LaunchConfig["target"], { kind: "java" }>> = {}): LaunchConfig =>
  ({ id: "lc-3", name: "跑测试", target: { kind: "java", path: "src/A.java", mode: "main", classes: [], args: [], extraClasspath: [], debug: false, coverage: false, ...over } });

describe("启动配置摘要", () => {
  it("中间件：堆与 web 应用都跟随全局时如实说明", () => {
    expect(launchSummary(middleware())).toBe("当前工程 · 堆随全局 · web 应用随全局");
  });
  it("中间件：显式堆按 GB 取整，带调试时标注", () => {
    expect(launchSummary(middleware({ heapMb: 8192, hotwebs: ["ncchr", "iwebap"], debug: true }))).toBe(
      "当前工程 · 8G · 2 个 web 应用 · 调试",
    );
  });
  it("摘要带启动工程名：两条只差工程的配置不能长得一样", () => {
    expect(launchSummary(middleware({ projectRoot: "C:\\work\\aier\\EyePortal" }))).toBe(
      "EyePortal · 堆随全局 · web 应用随全局",
    );
  });
  it("追加 -D 与启动前编译在摘要里说清", () => {
    expect(
      launchSummary(middleware({ vmExtra: ["-Dnc.exclude.modules=testbill"], compileBeforeStart: true })),
    ).toBe("当前工程 · 堆随全局 · web 应用随全局 · 1 个 -D · 启动前编译");
  });
  it("客户端：堆取整，调试开关写明", () => {
    expect(launchSummary(client({ heapMb: 768, debug: true }))).toBe("当前工程 · 1G · 调试");
    expect(launchSummary(client({ heapMb: 512 }))).toBe("当前工程 · 1G · 无调试");
  });
  it("Java：方式、目标数与调试/覆盖率", () => {
    expect(launchSummary(java({ mode: "test", classes: ["a.B#t", "a.C"], debug: true, coverage: true }))).toBe("JUnit · 2 个目标 · 调试 · 覆盖率");
  });
});

/*
 * 启动配置存工作区级（一条配置能指任意工程），所以不存在「读 A 拿到 B」的工程错位。
 * 仍然要防的是「已打开工作区、后端却说没有」：那时界面显示空列表，用户以为配置全丢了。
 */
describe("列表回声的工作区核对", () => {
  const list = (workspace?: string | null): LaunchConfigList => ({ configs: [], notes: [], savedId: null, workspace });
  it("有会话根、回声也说有工作区 → 原样放行", () => {
    expect(checkListWorkspace(true, list("C:\\ws")).workspace).toBe("C:\\ws");
    expect(checkListWorkspace(true, list("C:\\ws"))).toEqual(list("C:\\ws"));
  });
  it("有会话根、后端说没有工作区 → 报错，别显示成「配置全没了」", () => {
    expect(() => checkListWorkspace(true, list())).toThrow("读取错位");
    expect(() => checkListWorkspace(true, list(null))).toThrow("读取错位");
  });
  it("没会话根时后端返回空是正常的，不核对", () => {
    expect(() => checkListWorkspace(false, list())).not.toThrow();
    expect(() => checkListWorkspace(false, list(null))).not.toThrow();
  });
});

describe("启动配置派生", () => {
  it("按目标类型过滤，空列表安全", () => {
    const list: LaunchConfigList = { configs: [middleware(), client(), java()], notes: [], savedId: null };
    expect(launchConfigsOf(list, "middleware").map((c) => c.id)).toEqual(["lc-1"]);
    expect(launchConfigsOf(list, "java").map((c) => c.id)).toEqual(["lc-3"]);
    expect(launchConfigsOf(undefined, "client")).toEqual([]);
  });
  it("空模板按类型给对应形状，id 留空由后端分配", () => {
    expect(emptyLaunchConfig("middleware", "新配置")).toEqual({
      id: "",
      name: "新配置",
      target: {
        kind: "middleware",
        heapMb: null,
        hotwebs: null,
        debug: false,
        projectRoot: null,
        vmExtra: [],
        compileBeforeStart: false,
      },
    });
    expect(emptyLaunchConfig("java", "新配置").target).toMatchObject({ kind: "java", path: "", mode: "main", classes: [] });
  });
});

describe("选中配置转启动覆盖值", () => {
  it("未选中或类型不符 = 不覆盖", () => {
    expect(middlewareOverridesOf(null)).toBeUndefined();
    expect(middlewareOverridesOf(client())).toBeUndefined();
    expect(clientOverridesOf(middleware())).toBeUndefined();
  });
  it("中间件覆盖同时带堆、web 应用名单与调试开关", () => {
    expect(middlewareOverridesOf(middleware({ heapMb: 4096, hotwebs: ["ncchr"] }))).toEqual({
      heapMb: 4096,
      hotwebs: ["ncchr"],
      debug: false,
      projectRoot: null,
      vmExtra: [],
      compileBeforeStart: false,
    });
  });
  /*
   * 回归钉：覆盖值曾经只带堆与名单，debug 在覆盖链上被整条丢掉——下拉显示
   * 「调试」配置而 server_start 实际不带 JDWP（界面承诺 ≠ 真实启动）。
   */
  it("中间件覆盖带 debug：true 时启动必须收 JDWP 参数", () => {
    expect(middlewareOverridesOf(middleware({ debug: true }))).toEqual({
      heapMb: null,
      hotwebs: null,
      debug: true,
      projectRoot: null,
      vmExtra: [],
      compileBeforeStart: false,
    });
  });
  it("客户端覆盖同时带堆与调试开关", () => {
    expect(clientOverridesOf(client({ heapMb: 1024 }))).toEqual({
      heapMb: 1024,
      debug: false,
      projectRoot: null,
      compileBeforeStart: false,
    });
    expect(clientOverridesOf(client({ heapMb: 1024, debug: true }))).toEqual({
      heapMb: 1024,
      debug: true,
      projectRoot: null,
      compileBeforeStart: false,
    });
  });
});

describe("「保存为配置」的堆快照", () => {
  /*
   * 回归钉（2026-11-22 上线就绪审计 P2-3）：快照原来存服务状态里的**生效堆**。
   * 没选配置时生效堆就是全局默认 ⇒ 存进去把默认固化成显式覆盖，以后全局调成 8G，
   * 这份配置仍按 4G 起；选中「跟随全局」的配置时同样被固化成当时的默认值。
   */
  it("未选中配置：存 null（跟随全局），不固化生效堆", () => {
    expect(snapshotHeapOverride(null)).toBeNull();
  });
  it("选中「跟随全局」的配置：照搬 null，仍跟着默认走", () => {
    expect(snapshotHeapOverride(middleware({ heapMb: null }))).toBeNull();
    expect(snapshotHeapOverride(client({ heapMb: null }))).toBeNull();
  });
  it("选中带显式堆的配置：取其覆盖值原样延续", () => {
    expect(snapshotHeapOverride(middleware({ heapMb: 8192 }))).toBe(8192);
    expect(snapshotHeapOverride(client({ heapMb: 768 }))).toBe(768);
  });
  it("Java 目标没有堆字段：恒 null", () => {
    expect(snapshotHeapOverride(java())).toBeNull();
  });
});

describe("Java 配置与运行面板互转", () => {
  const target: JavaTarget = { kind: "java", path: "src/A.java", mode: "test", classes: ["a.B#t"], args: ["-x"], extraClasspath: ["lib/a.jar"], debug: false, coverage: false };
  it("结构态转文本态：数组合并成换行分隔", () => {
    expect(javaOptionsToRunConfig(target)).toEqual({ path: "src/A.java", mode: "test", classes: "a.B#t", args: "-x", extraClasspath: "lib/a.jar" });
  });
  it("文本态转结构态可 round-trip，调试/覆盖率由调用方给", () => {
    const config = javaOptionsToRunConfig(target);
    expect(runConfigToJavaOptions(config, true, true)).toEqual({ ...target, debug: true, coverage: true });
  });
  it("每行一项、去空白、丢空行", () => {
    const options = runConfigToJavaOptions(
      { path: " src/A.java ", mode: "test", classes: " a.B#t \n\n a.C", args: "-x\n", extraClasspath: "  \n lib/a.jar " },
      false,
      false,
    );
    expect(options).toEqual({ ...target, path: "src/A.java", classes: ["a.B#t", "a.C"], extraClasspath: ["lib/a.jar"] });
  });
});
