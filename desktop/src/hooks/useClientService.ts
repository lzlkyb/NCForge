import { servicePollInterval } from "../lib/servicePolling";
import { useMemo } from "react";
import { useCallback, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  clientCommandLine,
  clientRevealLog,
  clientStart,
  clientStatus,
  clientStop,
  type ClientPreview,
  type ClientStatus,
} from "../lib/client";
import type { ServerState } from "../lib/server";
import { readClientDebugModePref, writeClientDebugModePref } from "../lib/debugKeys";
import { debugModeSessionStore, debugSelectionKey, resolveDebug, setDebugManual } from "../lib/debugModeSession";
import { errorToast } from "../lib/errorToast";
import { useSessionStore } from "../lib/sessionStore";
import type { LaunchConfig } from "../lib/launchConfigs";

import { useServiceActions, type StartOverrides } from "./useServiceActions";
import { useCommandPreview } from "./useCommandPreview";

interface Options {
  /** 面板可见：不可见时不轮询（与中间件状态同一条约定）。 */
  visible: boolean;
  appHidden: boolean;
  /** 当前选中的客户端启动配置（null = 「默认」）；它的调试开关优先于长期偏好。 */
  selectedConfig: LaunchConfig | null;
}

/**
 * 客户端的状态轮询 + 起停命令。
 *
 * 和 `useServiceCommands` 分开而不是塞进同一个 hook：两个进程各有自己的 busy 锁，
 * 一边启动时不应该把另一边按钮也锁住。共享的只有「同帧同步锁防连点」这个模式。
 */
export function useClientService({ visible, appHidden, selectedConfig }: Options) {
  /**
   * 下次启动是否带 JDWP：**当场解析**，不同步进 state。
   *
   * 优先级：本次会话的手动勾选 > 选中的启动配置 > 长期偏好。手动勾选按选中态
   * 键控（见 `debugModeSession`），换配置自动作废。旧实现是「选中时同步进
   * state」，切 tab 回来 state 重置成偏好值而下拉还显示着「调试」配置——
   * 启动就不带 JDWP；现在没有任何可丢的同步步骤。
   */
  const manual = useSessionStore(debugModeSessionStore).client;
  const debugMode = resolveDebug("client", selectedConfig, manual, readClientDebugModePref());
  /** 用户明确选择：记本次会话覆盖，并按既有纪律把偏好一起落盘。 */
  const setDebugMode = useCallback((next: boolean) => {
    setDebugManual("client", debugSelectionKey(selectedConfig), next);
    writeClientDebugModePref(next);
  }, [selectedConfig]);
  /** 每次启动 +1，让日志面板换一代（后端启动时把旧日志轮转成 .1）。 */
  const [generation, setGeneration] = useState(0);
  const bumpGeneration = useCallback(() => setGeneration((g) => g + 1), []);
  const toggleDebugMode = useCallback(() => setDebugMode(!debugMode), [setDebugMode, debugMode]);
  const queryClient = useQueryClient();
  const pollInterval = useMemo(servicePollInterval, []);
  const query = useQuery({
    queryKey: ["client-status"],
    queryFn: clientStatus,
    refetchInterval: appHidden || !visible ? false : pollInterval,
    retry: false,
  });
  const { refetch, isError, error } = query;

  const patchState = useCallback(
    (next: ServerState) => {
      queryClient.setQueryData<ClientStatus>(["client-status"], (old) =>
        old ? { ...old, state: next } : old,
      );
    },
    [queryClient],
  );

  const { busy, start, stop, restart } = useServiceActions({
    name: "客户端", debugMode, startRequest: clientStart, stopRequest: clientStop,
    refetch, patchState, onGeneration: bumpGeneration,
  });
  const commandPreview = useCommandPreview<ClientPreview>();
  const loadPreview = commandPreview.load;

  const showCommandLine = useCallback(async (overrides?: StartOverrides) => {
    await loadPreview(
      // 工程根也要传给预览：选了 EyePortal 却按 newar 预览，等于让用户照着错的命令行核对
      () => clientCommandLine({ heapMb: overrides?.heapMb, projectRoot: overrides?.projectRoot }),
      "生成客户端命令行",
    );
  }, [loadPreview]);

  const revealLog = useCallback((previous = false) => {
    void clientRevealLog(previous).catch((e) => errorToast("打开客户端日志位置", e));
  }, []);

  return {
    status: query.data ?? null,
    isError,
    error,
    refetch,
    busy,
    start: (forceDebug?: boolean, overrides?: StartOverrides) => {
      if (forceDebug !== undefined) setDebugMode(forceDebug);
      return start(forceDebug, overrides);
    },
    stop,
    restart: (overrides?: StartOverrides) => restart(overrides),
    preview: commandPreview.preview,
    previewing: commandPreview.previewing,
    showCommandLine,
    closePreview: commandPreview.close,
    revealLog,
    debugMode,
    setDebugMode,
    toggleDebugMode,
    generation,
  };
}
