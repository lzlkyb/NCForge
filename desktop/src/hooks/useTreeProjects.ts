import { useEffect, useState } from "react";
import type { LinkedProject } from "../lib/linkedProjects";
import { resolvableProjects, treeProjects, workspaceProjects } from "../lib/treeProjects";

interface CacheEntry {
  at: number;
  /** `.classpath` 依赖闭包：「工程关联」页的数据源，也是「参与编译」的计数口径。 */
  projects: LinkedProject[];
  /** 工作区工程清单（Eclipse Package Explorer 口径）：**树顶行源**。 */
  workspaceProjects: LinkedProject[];
}

/** 读 `.classpath` 不贵但也不该每次切页都来一遍；30 秒后允许重读。 */
const CACHE_TTL_MS = 30_000;
const cache = new Map<string, CacheEntry>();

export interface TreeProjectsState {
  /** 只有磁盘上真实存在的工程根（闭包口径）。 */
  projects: LinkedProject[];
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
 * 两份列表在**同一个 hook** 里取：缓存 / 30s TTL / epoch 失效逻辑只有一份，
 * 拆成两个 hook 必然分叉（一个刷新了另一个不刷新，树顶与标题栏就对不上号）。
 */
export function useTreeProjects(root: string | null): TreeProjectsState {
  const key = root ?? "";
  const [state, setState] = useState<TreeProjectsState>(() => {
    const hit = key ? cache.get(key) : undefined;
    return hit
      ? { projects: hit.projects, workspaceProjects: hit.workspaceProjects, loading: false, error: null }
      : { projects: [], workspaceProjects: [], loading: root !== null, error: null };
  });

  useEffect(() => {
    if (!root) {
      setState({ projects: [], workspaceProjects: [], loading: false, error: null });
      return;
    }
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
      setState({ projects: hit.projects, workspaceProjects: hit.workspaceProjects, loading: false, error: null });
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
        setState({ projects: [], workspaceProjects: [], loading: false, error: "工程列表读取失败" });
        return;
      }
      const projects = closure ? resolvableProjects(closure) : [];
      const rows = workspace ? resolvableProjects(workspace) : projects;
      cache.set(key, { at: Date.now(), projects, workspaceProjects: rows });
      setState({ projects, workspaceProjects: rows, loading: false, error: null });
    })();
    return () => {
      alive = false;
    };
  }, [key, root]);

  return state;
}
