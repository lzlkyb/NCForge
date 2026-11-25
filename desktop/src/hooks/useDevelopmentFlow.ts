import { useEffect, useRef } from "react";
import { useSessionStore } from "../lib/sessionStore";
import { useWorkspaceSelector } from "../lib/workspaceSession";
import { cancelDevelopmentFlow, developmentFlowStore, dismissDevelopmentResult, runDevelopmentFlow, subscribeDevelopmentChanged } from "../lib/developmentFlowSession";
import { readDevelopmentOptions, saveDevelopmentOptions } from "../lib/developmentFlowPrefs";
import { clientOverridesOf, middlewareOverridesOf } from "../lib/launchConfigs";
import { targetProjectRoot } from "../lib/projectRoots";
import { useSelectedLaunchConfig } from "./useLaunchConfigs";
import type { DevelopmentOptions } from "../lib/developmentFlow";

export function useDevelopmentFlow(onChanged?: () => void, compileAll?: () => Promise<boolean>) {
  // v2 F14：选项与启动配置都按**目标工程**（焦点文件所属工程）取，不按会话根——
  // 打开 EyePortal 的文件时，对话框里该显示 EyePortal 上次勾的那套。
  const root = useWorkspaceSelector((s) => targetProjectRoot(s));
  const snapshot = useSessionStore(developmentFlowStore);
  const callbacks = useRef({ onChanged, compileAll }); callbacks.current = { onChanged, compileAll };
  useEffect(() => subscribeDevelopmentChanged(() => callbacks.current.onChanged?.()), []);
  const config = readDevelopmentOptions(root);
  // 启动配置的选中态在流程开始时取一次：之后改选择不影响已在跑的流程
  // （与「改全局配置要重启才生效」同一条边界）。
  const middlewareConfig = useSelectedLaunchConfig("middleware");
  const clientConfig = useSelectedLaunchConfig("client");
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
      middleware: middlewareOverridesOf(middlewareConfig),
      client: clientOverridesOf(clientConfig),
    }),
    cancel: () => cancelDevelopmentFlow(), save, dismiss: dismissDevelopmentResult,
    debugFromConfigs,
  };
}
