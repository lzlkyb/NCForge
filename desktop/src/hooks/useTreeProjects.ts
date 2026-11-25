import { useEffect, useState, useSyncExternalStore } from "react";
import type { LinkedProject } from "../lib/linkedProjects";
import { resolvableProjects, treeProjects, workspaceProjects } from "../lib/treeProjects";
import { clearProjectRoots, publishProjectRoots } from "../lib/projectRoots";

interface CacheEntry {
  at: number;
  /** `.classpath` 依赖闭包：仅作 `workspaceProjects` 命令失败时的退回形态。 */
  projects: LinkedProject[];
  /** 工作区工程清单（Eclipse Package Explorer 口径）：**树顶行源**。 */
  workspaceProjects: LinkedProject[];
}

/** 读 `.classpath` 不贵但也不该每次切页都来一遍；30 秒后允许重读。 */
const CACHE_TTL_MS = 30_000;
const cache = new Map<string, CacheEntry>();

/**
 * 缓存失效：导入 / 移除工程后由导入弹框调用。
 *
 * 「导入/移除后树顶 / 搜索 / 白名单 / SVN 四处即时一致」是 v2 验收口径之一——
 * 白名单与 SVN 在后端读的是实时配置（无缓存），但树顶行、元数据页、「全部工程」
 * 芯片数字都走这个 30s TTL 缓存，不清就要等半分钟才见效。
 *
 * 版本号 + 订阅：让所有在用的 `useTreeProjects`（文件树 / 元数据页 / 搜索页
 * 三处实例）立刻重取，而不是只清缓存等下次挂载。
 *
 * 归属判据快照（`projectRoots`，自动编译 / 语言服务按它定「打开谁编译谁」）
 * 一起作废：重取期间回落单根旧行为，比拿已删除的工程根去编要好。
 */
const treeProjectsListeners = new Set<() => void>();
let treeProjectsVersion = 0;

function subscribeTreeProjects(listener: () => void): () => void {
  treeProjectsListeners.add(listener);
  return () => treeProjectsListeners.delete(listener);
}

export function invalidateTreeProjects(): void {
  cache.clear();
  clearProjectRoots();
  treeProjectsVersion += 1;
  for (const l of treeProjectsListeners) l();
}

export interface TreeProjectsState {
  /**
   * 树顶要显示的工程（工作区口径）。`newar` 的 `.classpath` 一条 `/X` 引用都没有，
   * 闭包里只有它自己一行；同级工程 EyePortal / pm 走这份。
   *
   * 后端这条命令失败时**退回闭包口径**：树至少还是原来的多工程形态，不至于只剩一行。
   */
  workspaceProjects: LinkedProject[];
  loading: boolean;
  /**
   * 两份都读失败（`set_workspace` 刚切走、盘暂时不可读等）。
   *
   * 不弹 toast：树退回单工程仍然可用，失败信息留给「工程关联」弹框去说。
   */
  error: string | null;
}

/**
 * 文件树的工程列表。`root` 变了才重新解析；同一 root 下切页回来走缓存。
 *
 * 闭包与工作区清单在**同一个 hook** 里取：前者只当后者的失败退回（见下），
 * 缓存 / 30s TTL / epoch 失效逻辑只有一份，拆成两个 hook 必然分叉。
 */
export function useTreeProjects(root: string | null): TreeProjectsState {
  const key = root ?? "";
  // 失效广播：导入/移除后 invalidateTreeProjects() 让本 hook 重取（见其文档）
  const version = useSyncExternalStore(subscribeTreeProjects, () => treeProjectsVersion);
  const [state, setState] = useState<TreeProjectsState>(() => {
    const hit = key ? cache.get(key) : undefined;
    return hit
      ? { workspaceProjects: hit.workspaceProjects, loading: false, error: null }
      : { workspaceProjects: [], loading: root !== null, error: null };
  });

  useEffect(() => {
    if (!root) {
      setState({ workspaceProjects: [], loading: false, error: null });
      clearProjectRoots();
      return;
    }
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
      setState({ workspaceProjects: hit.workspaceProjects, loading: false, error: null });
      publishProjectRoots(root, hit.workspaceProjects.map((p) => p.root));
      return;
    }
    let alive = true;
    setState((s) => ({ ...s, loading: true, error: null }));
    void (async () => {
      // 分开 catch：一条失败不该把另一条也拖成失败
      const [closure, workspace] = await Promise.all([
        treeProjects().catch(() => null),
        workspaceProjects().catch(() => null),
      ]);
      if (!alive) return;
      if (!closure && !workspace) {
        setState({ workspaceProjects: [], loading: false, error: "工程列表读取失败" });
        return;
      }
      const closureRows = closure ? resolvableProjects(closure) : [];
      const rows = workspace ? resolvableProjects(workspace) : closureRows;
      cache.set(key, { at: Date.now(), projects: closureRows, workspaceProjects: rows });
      setState({ workspaceProjects: rows, loading: false, error: null });
      // 归属判据快照（F12）：自动编译 / 语言服务按它定「打开谁编译谁」
      publishProjectRoots(root, rows.map((p) => p.root));
    })();
    return () => {
      alive = false;
    };
  }, [key, root, version]);

  return state;
}
