import { useCallback, useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  checkListWorkspace,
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
import { useLaunchEdit } from "./useLaunchEdit";
import { debugModeSessionStore, debugSelectionKey, resolveDebug } from "../lib/debugModeSession";
import { useSessionStore } from "../lib/sessionStore";
import { useWorkspaceSelector } from "../lib/workspaceSession";
import { errorToast } from "../lib/errorToast";

/**
 * 启动配置的查询与变更。
 *
 * 🔴 **没有「读哪个工程」这个选择**：配置存工作区级（一条配置能指任意工程，见
 * `lib/launchConfigs.ts` 文件头）。原来按目标工程根分 key，服务抽屉读焦点工程、
 * 开始开发读会话根 —— 两条路读两个文件，在 EyePortal 的标签页上选了
 * `EyePortal_Server` 再点开始开发，解析不到就**静默回落成会话根**。
 * 现在只剩一份，这个分叉从结构上消失。
 *
 * queryKey 仍带会话根：换工作区要重新拉，顺带让两份工作区的缓存天然分开。
 */
const launchConfigsKey = (sessionRoot: string | null | undefined) =>
  ["launch-configs", sessionRoot ?? null] as const;

export function useLaunchConfigList() {
  const sessionRoot = useWorkspaceSelector((s) => s.root);
  return useQuery({
    queryKey: launchConfigsKey(sessionRoot),
    // 回声核对：读 A 拿到 B 的清单是「静默给别人参数」级别的错，见 checkListWorkspace
    queryFn: async () => checkListWorkspace(!!sessionRoot, await listLaunchConfigs()),
    staleTime: 10_000,
    retry: false,
  });
}

/**
 * 当前选中的配置对象；id 解析不到（工作区换了、配置被删）= null。
 *
 * 唯一一份配置 → 不需要「按哪个根读」的参数。这也让「开始开发」与抽屉天然同源。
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
export function useMiddlewareLaunch(): {
  debug: boolean;
  overrides: MiddlewareOverrides;
  selectionKey: string;
} {
  const config = useSelectedLaunchConfig("middleware");
  const manual = useSessionStore(debugModeSessionStore).middleware;
  const edit = useLaunchEdit("middleware", config);
  return {
    debug: resolveDebug("middleware", config, manual, readDebugModePref()),
    // 临时编辑（抽屉里换启动工程 / 加 -D / 勾「启动前编译」）必须在这里合并：
    // 抽屉的启动按钮、底部「开始开发」、任务链里的「重启 NC 服务」三条路共用这一份，
    // 少一条就会出现「抽屉里选了 EyePortal，任务链起的还是 newar」。
    overrides: {
      ...(middlewareOverridesOf(config) ?? {}),
      projectRoot: edit.projectRoot,
      vmExtra: edit.vmExtra,
      compileBeforeStart: edit.compileBeforeStart,
    },
    selectionKey: debugSelectionKey(config),
  };
}

/**
 * 下拉 + 「保存为配置 / 复制 / 删除」用的全套状态。
 *
 * 换**工作区**时清空选择：旧工作区的配置 id 在新工作区解析不到，留着会让
 * 「切回来又自动选中」——用户没选过却按旧参数启动。现在配置本就只有一份
 * （工作区级），换工作区等于换文件，这条清空仍然必要。
 *
 * `stale`：选中了一个 id，但当前列表里没有它。**不能当无事发生** —— 用户看到
 * 下拉里写着「EyePortal_Server」，实际启动用的是默认值，那是最难查的一类缺陷
 * （本轮把两条读路径合流就是为了消灭它，剩下的成因是配置被删/文件坏了）。
 */
export function useLaunchConfigs(kind: LaunchKind) {
  const query = useLaunchConfigList();
  const queryClient = useQueryClient();
  const selection = useSessionStore(launchSelectionStore);
  const sessionRoot = useWorkspaceSelector((s) => s.root);
  const lastRoot = useRef(sessionRoot);
  useEffect(() => {
    if (lastRoot.current === sessionRoot) return;
    lastRoot.current = sessionRoot;
    clearLaunchSelection();
  }, [sessionRoot]);

  const configs = query.data?.configs.filter((c) => c.target.kind === kind) ?? [];
  const selected = query.data?.configs.find((c) => c.id === selection[kind]) ?? null;
  const stale = selection[kind] !== null && query.data !== undefined && selected === null;
  const select = useCallback((id: string | null) => selectLaunchConfig(kind, id), [kind]);
  // 依赖用 `sessionRoot` 这个**字符串**而不是 `launchConfigsKey(...)` 的返回值：
  // 后者每次渲染都是新数组，useCallback 会次次失效（save/remove 的引用一路抖下去）。

  /** 变更后返回「新建/更新后的那条配置」，供调用方顺手选中；失败返回 null。 */
  const save = useCallback(
    async (config: LaunchConfig): Promise<LaunchConfig | null> => {
      try {
        // 四个命令都返回**全量列表**（省掉「改完再 list 一次」的 IPC，那一路最容易
        // 和并发的一次保存交叉、拿到旧列表），所以这里直接覆盖缓存，不再 refetch。
        const list = await saveLaunchConfig(config);
        queryClient.setQueryData(launchConfigsKey(sessionRoot), list);
        // 后端回传入库后的 id：不再靠前后列表差集（缓存未预热时差集恒真，会选中旧配置）
        return list.configs.find((c) => c.id === list.savedId) ?? null;
      } catch (e) {
        errorToast("保存启动配置", e);
        return null;
      }
    },
    [queryClient, sessionRoot],
  );

  const duplicate = useCallback(
    async (id: string): Promise<LaunchConfig | null> => {
      try {
        const list = await duplicateLaunchConfig(id);
        queryClient.setQueryData(launchConfigsKey(sessionRoot), list);
        return list.configs.find((c) => c.id === list.savedId) ?? null;
      } catch (e) {
        errorToast("复制启动配置", e);
        return null;
      }
    },
    [queryClient, sessionRoot],
  );

  const remove = useCallback(
    async (id: string) => {
      try {
        const list = await deleteLaunchConfig(id);
        queryClient.setQueryData(launchConfigsKey(sessionRoot), list);
        // 删的是当前选中项时回落默认：留着 id 会让下拉显示空白而实际又不覆盖。
        if (launchSelectionStore.get()[kind] === id) selectLaunchConfig(kind, null);
      } catch (e) {
        errorToast("删除启动配置", e);
      }
    },
    [kind, queryClient, sessionRoot],
  );

  return {
    configs,
    selected,
    stale,
    notes: query.data?.notes ?? [],
    loading: query.isLoading,
    select,
    save,
    duplicate,
    remove,
  };
}
