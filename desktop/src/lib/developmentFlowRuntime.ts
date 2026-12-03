import { compileCancel } from "./compile";
import { clientStart, clientStatus, clientStop } from "./client";
import { attachDebugger } from "./debugSession";
import { deployApply } from "./deploy";
import { isNcTaskRunning } from "./ncTasks";
import { operationActive } from "./operations";
import { serverStart, serverStatus, serverStop } from "./server";
import { getSession } from "./workspaceSession";
import { sameDevelopmentRoot, type DevelopmentOverrides, type DevelopmentRuntime } from "./developmentFlow";

/** 与既有命令/编译反馈共用运行时，不额外挂载 useModuleCompile 的订阅。 */
export function developmentRuntime(root: string, compileAll?: (root?: string | null) => Promise<boolean>, overrides?: DevelopmentOverrides): DevelopmentRuntime {
  let compileOwned = false;
  /**
   * 本流程是否已经编过（`options.compile` 为真时 `compile()` 会先编启动工程闭包）。
   *
   * 用它压掉「启动前编译」在流程里的重复：配置里勾了它、流程又勾了「先编译」，
   * 会连编两轮同一个闭包（第二轮只是命中增量清单，但多一轮全工程清单扫描 + 日志）。
   * 流程**没**勾编译时（默认不勾）必须让配置里的「启动前编译」生效——所以按
   * 「编过没编过」决定，而不是一律传 false。
   */
  let compiled = false;
  return {
    root,
    launchProject: (target) =>
      (target === "middleware"
        ? overrides?.middleware?.projectRoot
        : overrides?.client?.projectRoot) ?? root,
    currentRoot: () => getSession().root,
    async status(target) {
      if (target === "client") return clientStatus();
      const s = await serverStatus();
      return { ...s, portConflict: !!s.portOwner && !s.portOwnedBySelf };
    },
    async compile() {
      if (getSession().compiling || isNcTaskRunning()) throw new Error("已有编译或 NC 任务在运行，请等待完成");
      compileOwned = true;
      try {
        // 编译回调必须关闭后端的隐式投送，由本流程的 deploy 选项统一决定。
        if (!compileAll) throw new Error("编译入口尚未就绪，请返回代码页后重试");
        // 编**本次要启动的工程**的依赖闭包（依赖在前、跨工程）。中间件与客户端各选
        // 一个工程是允许的（Eclipse 就是这样），两个不同就各编一遍：一次调用只能
        // 表达一条闭包——这也正是「一条 launch 挂不下两个不相交工程」的硬限制。
        const serverRoot = overrides?.middleware?.projectRoot ?? root;
        let ok = await compileAll(serverRoot);
        const clientRoot = overrides?.client?.projectRoot;
        if (ok && clientRoot && !sameDevelopmentRoot(clientRoot, serverRoot)) {
          ok = await compileAll(clientRoot);
        }
        if (ok) compiled = true;
        return ok;
      } finally { compileOwned = false; }
    },
    async cancelCompile() {
      if (compileOwned && sameDevelopmentRoot(getSession().root, root)) await compileCancel();
    },
    deploy: deployApply,
    async start(target, debug, requestId) {
      if (operationActive(target === "middleware" ? "service.stop" : "client.stop")) throw new Error("服务正在停止，请等待完成后再开始开发");
      // 覆盖值来自流程开始时的启动配置选择，只在本次启动生效（与抽屉里的启动按钮
      // 同一条路径），不写回全局配置。放工厂闭包而不是 start 参数：executeDevelopmentFlow
      // 不该知道启动配置的存在。
      // debug 与流程设置里的勾选取或：配置说带调试就必须带 JDWP——曾经覆盖值只带
      // 堆与 web 名单，配置的 debug 在流程里被整条丢掉，「开始开发」起来的目标
      // 附加不上调试器。
      if (target === "middleware") {
        const own = overrides?.middleware;
        return serverStart(debug || own?.debug === true, { skipDeploy: true, requestId, heapMb: own?.heapMb, hotwebs: own?.hotwebs, projectRoot: own?.projectRoot, vmExtra: own?.vmExtra, compileBeforeStart: own?.compileBeforeStart === true && !compiled });
      }
      const own = overrides?.client;
      return clientStart(debug || own?.debug === true, { requestId, heapMb: own?.heapMb, projectRoot: own?.projectRoot, compileBeforeStart: own?.compileBeforeStart === true && !compiled });
    },
    stop: (target, expectedRunId) => target === "middleware" ? serverStop(expectedRunId) : clientStop(expectedRunId),
    attach: (target) => attachDebugger(target === "middleware" ? "server" : "client"),
    requestId: () => crypto.randomUUID(),
  };
}
