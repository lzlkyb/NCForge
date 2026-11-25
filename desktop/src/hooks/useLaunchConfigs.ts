import { useCallback, useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  deleteLaunchConfig,
  duplicateLaunchConfig,
  listLaunchConfigs,
  middlewareOverridesOf,
  saveLaunchConfig,
  type LaunchConfig,
  type LaunchKind,
  type MiddlewareOverrides,
} from "../lib/launchConfigs";
import { clearLaunchSelection, launchSelectionStore, selectLaunchConfig } from "../lib/launchConfigSession";
import { readDebugModePref } from "../lib/debugKeys";
import { debugModeSessionStore, debugSelectionKey, resolveDebug } from "../lib/debugModeSession";
import { useSessionStore } from "../lib/sessionStore";
import { useWorkspaceSelector } from "../lib/workspaceSession";
import { targetProjectRoot } from "../lib/projectRoots";
import { errorToast } from "../lib/errorToast";

/**
 * 启动配置跟着**目标工程**走（v2 F14/F16）：焦点文件属于哪个工程，读的就是哪个
 * 工程的 `.ncforge/launches.json`；没有焦点文件时回落会话根。
 *
 * 单独抽成 hook 是因为它必须参与渲染：切到另一个工程的标签页时，
 * 下拉里的配置、选中态、notes 全都要跟着换成那一个工程的。
 */
export function useLaunchTargetRoot(): string | null {
  return useWorkspaceSelector((s) => targetProjectRoot(s));
}

/**
 * 启动配置的查询与变更。
 *
 * 查询 key 带目标工程根：`launches.json` 按工程存，换工程就是另一份文件，
 * 让缓存自然分开，不需要在切工程时手动失效。无工作区时后端返回空列表
 * （不是错误），所以未打开工程也能安全渲染。
 *
 * 四个命令都返回**全量列表**（后端设计：省掉每次变更后再 list 一次 IPC），
 * 所以变更后直接 `setQueryData` 覆盖，不再 refetch。
 */
export function useLaunchConfigList() {
  const root = useLaunchTargetRoot();
  return useQuery({
    queryKey: ["launch-configs", root ?? null],
    queryFn: () => listLaunchConfigs(root),
    staleTime: 10_000,
    retry: false,
  });
}

/**
 * 当前选中的配置对象；id 解析不到（换过工程、配置被删）= 默认，返回 null。
 */
export function useSelectedLaunchConfig(kind: LaunchKind): LaunchConfig | null {
  const query = useLaunchConfigList();
  const selection = useSessionStore(launchSelectionStore);
  const id = selection[kind];
  return query.data?.configs.find((c) => c.id === id) ?? null;
}

/**
 * 中间件本次启动的生效调试开关 + 覆盖值 + 选中态键。
 *
 * 抽屉的启动按钮、底部「开始开发」流程、任务链里的「重启 NC 服务」三条路径
 * 共用这一份解析——少一条就会出现「抽屉里选了 8G 调试、任务链起的还是 4G」。
 * 解析规则见 `lib/debugModeSession`（手动勾选 > 选中配置 > 长期偏好）；
 * `selectionKey` 供手动勾选记录「本次会话临时覆盖」时标注生效的选中态。
 */
export function useMiddlewareLaunch(): { debug: boolean; overrides: MiddlewareOverrides | undefined; selectionKey: string } {
  const config = useSelectedLaunchConfig("middleware");
  const manual = useSessionStore(debugModeSessionStore).middleware;
  return {
    debug: resolveDebug("middleware", config, manual, readDebugModePref()),
    overrides: middlewareOverridesOf(config),
    selectionKey: debugSelectionKey(config),
  };
}

/**
 * 下拉 + 「保存为配置 / 复制 / 删除」用的全套状态。
 *
 * 换工程时清空选择：旧工程的配置 id 在新工程解析不到，留着会让
 * 「切回来又自动选中」——用户没选过却按旧参数启动。
 */
export function useLaunchConfigs(kind: LaunchKind) {
  const query = useLaunchConfigList();
  const queryClient = useQueryClient();
  const selection = useSessionStore(launchSelectionStore);
  const root = useLaunchTargetRoot();
  const lastRoot = useRef(root);
  useEffect(() => {
    if (lastRoot.current === root) return;
    lastRoot.current = root;
    clearLaunchSelection();
  }, [root]);

  const configs = query.data?.configs.filter((c) => c.target.kind === kind) ?? [];
  const selected = query.data?.configs.find((c) => c.id === selection[kind]) ?? null;
  const select = useCallback((id: string | null) => selectLaunchConfig(kind, id), [kind]);

  /** 变更后返回「新建/更新后的那条配置」，供调用方顺手选中；失败返回 null。 */
  const save = useCallback(
    async (config: LaunchConfig): Promise<LaunchConfig | null> => {
      try {
        const list = await saveLaunchConfig(config, root);
        queryClient.setQueryData(["launch-configs", root ?? null], list);
        // 后端回传入库后的 id：不再靠前后列表差集（缓存未预热时差集恒真，会选中旧配置）
        return list.configs.find((c) => c.id === list.savedId) ?? null;
      } catch (e) {
        errorToast("保存启动配置", e);
        return null;
      }
    },
    [queryClient, root],
  );

  const duplicate = useCallback(
    async (id: string): Promise<LaunchConfig | null> => {
      try {
        const list = await duplicateLaunchConfig(id, root);
        queryClient.setQueryData(["launch-configs", root ?? null], list);
        return list.configs.find((c) => c.id === list.savedId) ?? null;
      } catch (e) {
        errorToast("复制启动配置", e);
        return null;
      }
    },
    [queryClient, root],
  );

  const remove = useCallback(
    async (id: string) => {
      try {
        const list = await deleteLaunchConfig(id, root);
        queryClient.setQueryData(["launch-configs", root ?? null], list);
        // 删的是当前选中项时回落默认：留着 id 会让下拉显示空白而实际又不覆盖。
        if (launchSelectionStore.get()[kind] === id) selectLaunchConfig(kind, null);
      } catch (e) {
        errorToast("删除启动配置", e);
      }
    },
    [kind, queryClient, root],
  );

  return { configs, selected, notes: query.data?.notes ?? [], loading: query.isLoading, select, save, duplicate, remove };
}
