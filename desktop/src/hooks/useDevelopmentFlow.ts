import { useEffect, useRef } from "react";
import { useSessionStore } from "../lib/sessionStore";
import { useWorkspaceSelector } from "../lib/workspaceSession";
import { cancelDevelopmentFlow, developmentFlowStore, dismissDevelopmentResult, runDevelopmentFlow, subscribeDevelopmentChanged } from "../lib/developmentFlowSession";
import { readDevelopmentOptions, saveDevelopmentOptions } from "../lib/developmentFlowPrefs";
import { clientOverridesOf, middlewareOverridesOf } from "../lib/launchConfigs";
import { useSelectedLaunchConfig } from "./useLaunchConfigs";
import { useLaunchEdit } from "./useLaunchEdit";
import type { DevelopmentOptions } from "../lib/developmentFlow";

export function useDevelopmentFlow(onChanged?: () => void, compileAll?: (root?: string | null) => Promise<boolean>) {
  // 🔴 这里必须用**会话根**，不能用目标工程根（焦点文件所属工程）。
  // 流程是会话级的：`developmentRuntime` 的身份、编译取消判据、中间件/客户端的
  // `projectRoot` 全都是会话根（见 `developmentFlow.ts::validateReuse`）。
  // 按焦点文件的工程读选项与启动配置，会出现「在 EyePortal 的文件上点开始开发 →
  // 编的是 newar、投送的是 newar，却用 EyePortal 的堆/调试设置去起那个唯一的
  // 中间件」——配置来源和执行对象错位，比不生效更糟。
  // 启动配置本身仍然按工程存（抽屉里启动 EyePortal 的中间件就读 EyePortal 那份），
  // 那部分见 `useLaunchConfigList` / `useLaunchConfigs`。
  const root = useWorkspaceSelector((s) => s.root);
  const snapshot = useSessionStore(developmentFlowStore);
  const callbacks = useRef({ onChanged, compileAll }); callbacks.current = { onChanged, compileAll };
  useEffect(() => subscribeDevelopmentChanged(() => callbacks.current.onChanged?.()), []);
  const config = readDevelopmentOptions(root);
  // 启动配置的选中态在流程开始时取一次：之后改选择不影响已在跑的流程
  // （与「改全局配置要重启才生效」同一条边界）。
  const middlewareConfig = useSelectedLaunchConfig("middleware", root);
  const clientConfig = useSelectedLaunchConfig("client", root);
  // 抽屉里的临时编辑（换启动工程 / 加 -D / 勾启动前编译）也要进流程：两个入口在
  // 同一个页面上，用户不会认为「抽屉里选了 EyePortal」和「开始开发起的是哪个工程」
  // 是两回事。少这一层就是「选了 EyePortal，点开始开发起的是配置里那个」。
  const middlewareEdit = useLaunchEdit("middleware", middlewareConfig);
  const clientEdit = useLaunchEdit("client", clientConfig);
  const save = (options: DevelopmentOptions) => {
    if (!root) throw new Error("先打开工程再保存开发流程");
    saveDevelopmentOptions(root, options);
    developmentFlowStore.set({ prefsVersion: developmentFlowStore.get().prefsVersion + 1 });
  };
  // 选中的配置里指定了调试的（按目标）：流程启动会带上 JDWP，与上方勾选取或。
  // 只作展示——不让「开始开发」对话框里的复选框说谎。
  const debugFromConfigs = [
    middlewareConfig?.target.kind === "middleware" && middlewareConfig.target.debug ? `中间件「${middlewareConfig.name}」` : null,
    clientConfig?.target.kind === "client" && clientConfig.target.debug ? `客户端「${clientConfig.name}」` : null,
  ].filter((name): name is string => name !== null);
  return {
    root, config, snapshot,
    running: snapshot.state === "running" || snapshot.state === "cancelling",
    start: (options = config) => runDevelopmentFlow(options, callbacks.current.compileAll, {
      middleware: {
        ...middlewareOverridesOf(middlewareConfig),
        projectRoot: middlewareEdit.projectRoot,
        vmExtra: middlewareEdit.vmExtra,
        compileBeforeStart: middlewareEdit.compileBeforeStart,
      },
      client: {
        ...clientOverridesOf(clientConfig),
        projectRoot: clientEdit.projectRoot,
        compileBeforeStart: clientEdit.compileBeforeStart,
      },
    }),
    cancel: () => cancelDevelopmentFlow(), save, dismiss: dismissDevelopmentResult,
    debugFromConfigs,
  };
}
