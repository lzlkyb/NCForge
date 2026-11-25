import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createDirRefresher } from "../../lib/dirRefresh";
import { baseName, encodingMarks, joinPath, listDir, type DirItem } from "../../lib/workspace";
import { collapseChain } from "../../lib/treeCompact";
import { SRC_DIR, ncDepthOffset } from "../../lib/ncStructure";
import { useTreeWatch } from "./useTreeWatch";
import { useTreeReveal } from "./useTreeReveal";
import { useTreeExpansion } from "./useTreeExpansion";
import { pathKey } from "../../lib/treeSvn";
import { isUnderPath } from "../../lib/treeProjects";
import { getSession, setSession, setTree, useWorkspaceSelector } from "../../lib/workspaceSession";
import { usePackageIndexes } from "../../hooks/usePackageIndexes";
import {
  invalidatePackageRoots,
  packageRootsOf,
  requestPackageRoots,
  usePackageRoots,
} from "../../hooks/usePackageRoots";
import { usePackageWarmup } from "../../hooks/usePackageWarmup";
import { workspaceEpoch } from "../../lib/workspaceEpoch";

let directoryReads: { root: string; epoch: number; pending: Map<string, Promise<void>> } | undefined;

/**
 * 文件树的数据层：按需加载某一层、维护展开态与编码标记。
 *
 * 状态存在 `lib/workspaceSession` 而不是 useState：切页面会卸载组件，
 * 留在本地状态里的话，从搜索页跳回来就得重新点开一遍。
 *
 * 为什么列目录与编码标记分开跑：列表先出来，标记晚一拍到，展开目录不用等它。
 *
 * `projectRoots` 是多工程树的全部根（不含时只有当前工作区）。展开 / 定位只看路径
 * 归属，不关心它是不是当前工程——浏览别的工程是允许的，写操作才受限制。
 *
 * `hoist` = NC 结构视图的摊平判断（`FileTree` 传进来）。它只影响两件事：
 * 展开业务组件时把 `src` 那一层也预读出来；`depthOf` 少算一层。
 */
export function useTreeLoad(
  root: string,
  compact: boolean,
  projectRoots?: string[],
  hoist?: (dir: string) => boolean,
  packageView = false,
  activePath: string | null = null,
) {
  // 只订阅树：整会话订阅下，每次 dirty 翻转 / 编译状态变化都会把整棵树重渲染一遍
  const tree = useWorkspaceSelector((s) => s.tree);
  const epoch = workspaceEpoch();
  const { dirs, marks } = tree;
  const [filteredTree, setFilteredTree] = useState<{ root: string; mode: "problems" | "changes"; expanded: Set<string> } | null>(null);
  const filtered = filteredTree?.root === root ? filteredTree : null;
  // 包视图有自己的展开态；没写过时回落到文件视图那一份，避免首次切换把树清空。
  const viewExpanded = packageView ? tree.expandedPackages ?? tree.expanded : tree.expanded;
  const expanded = filtered?.expanded ?? viewExpanded;
  const setMode = useCallback((mode: "problems" | "changes" | null) => {
    if (!mode) return setFilteredTree(null);
    const current = getSession().tree;
    const seed = packageView ? current.expandedPackages ?? current.expanded : current.expanded;
    setFilteredTree({ root, mode, expanded: seed });
  }, [root, packageView]);
  const filterMode = useRef(filtered?.mode ?? null);
  filterMode.current = filtered?.mode ?? null;
  const fallbackRoots = useMemo(() => [root], [root]);
  const projects = projectRoots && projectRoots.length > 0 ? projectRoots : fallbackRoots;
  // 不等 `expanded`：包视图的形状（源码根在哪）决定第一帧怎么画，越早开始越少变形
  const packageRoots = usePackageRoots(projects, packageView);
  /**
   * 等包结构就绪再按它的投影定位。
   *
   * 不等的话，定位会在「还不知道哪些目录是源码根」时先按真实目录展开（`src → com →
   * aier`），索引一到整棵树立刻变形——这就是「重新加载时先按文件视图、再变成包视图」。
   */
  const resolveRoots = useCallback(async () => {
    if (!packageView) return undefined;
    await requestPackageRoots(projects);
    return packageRootsOf(projects);
  }, [packageView, projects]);
  const { indexes: packageIndexes, ensure, invalidate } = usePackageIndexes(root, packageRoots, expanded, epoch);
  if (directoryReads?.root !== root || directoryReads.epoch !== epoch) {
    directoryReads = { root, epoch, pending: new Map() };
  }
  const reads = directoryReads.pending;

  /**
   * 问后端这一层的 `.java` 里，哪些是「磁盘 UTF-8、Eclipse 却按 GBK 读」。
   *
   * 白名单 = 任一显示工程根（`projects`）：v2 起读写关卡已放宽到全部显示工程
   * （别工程也可写，见后端 `allowed_project_roots`），编码标记没有再单根的理由——
   * 否则展开别工程的目录只会拿到一串拒绝错误。失败就当没有标记——这是提示，
   * 不该让目录打不开。
   */
  const markEncodings = useCallback(
    async (dir: string, items: DirItem[]) => {
      if (workspaceEpoch() !== epoch || getSession().tree.root !== root || !projects.some((p) => isUnderPath(dir, p))) return;
      const files = items
        .filter((i) => !i.isDir && i.name.toLowerCase().endsWith(".java"))
        .map((i) => joinPath(dir, i.name));
      if (files.length === 0) return;
      try {
        const found = await encodingMarks(files);
        setTree((t) => {
          if (t.root !== root || workspaceEpoch() !== epoch) return t;
          const next = { ...t.marks };
          // 这一层刚重扫过：先清旧标记，文件改回 GBK 后徽标才会消失
          for (const p of files) delete next[p];
          for (const m of found) next[m.path] = m;
          return { ...t, marks: next };
        });
      } catch {
        // 忽略：标记是附加信息
      }
    },
    [root, epoch, projects],
  );

  const load = useCallback(
    (path: string): Promise<void> => {
      if (workspaceEpoch() !== epoch || getSession().tree.root !== root) return Promise.resolve();
      const pending = reads.get(path);
      if (pending) return pending;
      // 已经有内容就别退回「加载中…」，刷新时列表原地替换，不闪
      setTree((t) =>
        t.dirs[path]?.status === "ok"
          ? t
          : { ...t, dirs: { ...t.dirs, [path]: { status: "loading" } } },
      );
      const read = listDir(path).then(items => {
        setTree((t) => t.root !== root || workspaceEpoch() !== epoch ? t : { ...t, dirs: { ...t.dirs, [path]: { status: "ok", items } } });
        void markEncodings(path, items);
      }, e => {
        setTree((t) => t.root !== root || workspaceEpoch() !== epoch ? t : ({
          ...t,
          dirs: { ...t.dirs, [path]: { status: "error", message: String(e) } },
        }));
      }).finally(() => { reads.delete(path); });
      reads.set(path, read);
      return read;
    },
    [markEncodings, root, epoch, reads],
  );
  const loadIfMissing = useCallback((path: string) =>
    getSession().tree.dirs[path]?.status === "ok" ? Promise.resolve() : load(path), [load]);
  const preparePackage = useCallback(async (path: string) => {
    await Promise.all([loadIfMissing(path), ensure(path)]);
  }, [loadIfMissing, ensure]);
  usePackageWarmup(root, packageRoots, activePath, preparePackage);

  /**
   * 外部改动（SVN 更新、Eclipse 保存、脚本生成文件）：后端把改动合并成一批目录报上来。
   * 只刷新已经读过的目录——没展开过的目录没有缓存，下次展开时本来就会读最新的。
   *
   * `rescan` = 平台丢了监听范围（如 inotify 上限、根目录被替换），这时后端不知道
   * 具体改了哪些目录，只能把读过的一层全部重读。层数受展开深度限制，代价可控。
   *
   * 实际读盘交给 `refresher`：限并发、按路径去重、一轮只写一次树（见 lib/dirRefresh）。
   * rescan 时几百个目录不再同时飞 IPC、也不再触发几百次整棵树重渲染。
   */
  const refresher = useMemo(
    () =>
      createDirRefresher({
        limit: 4,
        read: async (dir: string) => {
          // The event can arrive after a foreground or warm-up read started. Read again
          // after it settles, so an older snapshot cannot undo the refresh.
          await reads.get(dir);
          if (workspaceEpoch() !== epoch) return { status: "error" as const, message: "工作区已切换" };
          try {
            return { status: "ok" as const, items: await listDir(dir) };
          } catch (e) {
            return { status: "error" as const, message: String(e) };
          }
        },
        apply: (results) => {
          setTree((t) => {
            // 读盘期间换了工作区：旧结果不能写进新树
            if (t.root !== root || workspaceEpoch() !== epoch) return t;
            const dirs = { ...t.dirs };
            for (const [dir, st] of results) dirs[dir] = st;
            return { ...t, dirs };
          });
          for (const [dir, st] of results) if (st.status === "ok") void markEncodings(dir, st.items);
        },
      }),
    [root, markEncodings, epoch, reads],
  );

  const refreshDirs = useCallback(
    (changed: string[], rescan: boolean) => {
      if (!rescan && changed.length === 0) return;
      // `.classpath` 与 `manifest.xml` 都躺在工程根：根这一层有改动就重算源码根，
      // 否则改了工程结构还得重启才生效。
      if (rescan || changed.some(dir => projects.some(p => pathKey(p) === pathKey(dir)))) {
        invalidatePackageRoots(projects);
      }
      const wanted = rescan ? null : new Set(changed.map(pathKey));
      const todo: string[] = [];
      for (const dir of Object.keys(getSession().tree.dirs)) {
        if (!wanted || wanted.has(pathKey(dir))) todo.push(dir);
      }
      void refresher.request(todo).catch(() => {});
    },
    [refresher, projects],
  );

  useTreeWatch(refreshDirs, invalidate, packageView);

  // 工作区根变化（首次打开 / 更换目录）时重置整棵树，只展开根。
  // 根没变（= 只是切页面回来）就直接复用缓存，不再打一次 IPC。
  //
  // 只有 ok / loading 才算「可复用」：上次加载失败（比如盘还没挂上）也算有缓存的话，
  // 切页回来永远不会重试，用户只能一直看着那行错误。
  useEffect(() => {
    const cached = getSession().tree;
    const dir = cached.dirs[root];
    if (cached.root === root && (dir?.status === "ok" || dir?.status === "loading")) return;
    setSession({ tree: { root, expanded: new Set([root]), expandedPackages: new Set([root]), dirs: {}, marks: {} } });
    void load(root);
  }, [root, load]);

  // 「压缩中间包」要往下多看几层：某个目录展开后，若它一路只有一个子目录，
  // 把链条末端也预读出来，行标题才能稳定显示成 `com.aier.erp`。
  // 不预读的话，用户每展开一次标题就变一次（com → com.aier → …），很难受。
  useEffect(() => {
    if (!compact || packageView) return;
    for (const dir of expanded) {
      const chain = collapseChain(dir, baseName(dir), dirs);
      if (chain.tail !== dir && !dirs[chain.tail]) void load(chain.tail);
    }
  }, [compact, packageView, expanded, dirs, load]);

  // NC 结构视图要把 `src` 摊平：业务组件模块展开时，顺手把它那一层也读出来，
  // 否则 `src` 会先凭空消失一帧、子目录下一拍才补上。
  //
  // 只在 `dirs[模块]` 确实有 `src` 时才读，不会凭猜测制造一堆失败记录；
  // 读失败时 `visibleChildren` 会把 `src` 原样露出来，错误不会被吞掉。
  useEffect(() => {
    if (!hoist) return;
    for (const dir of expanded) {
      if (!hoist(dir)) continue;
      const st = dirs[dir];
      if (st?.status !== "ok") continue;
      const hasSrc = st.items.some((i) => i.isDir && i.name.toLowerCase() === SRC_DIR);
      const src = joinPath(dir, SRC_DIR);
      if (hasSrc && !dirs[src]) void load(src);
    }
  }, [hoist, expanded, dirs, load]);

  const { expand, toggle, toggleRow, setExpandedPaths, collapseBranches, canCollapse } = useTreeExpansion({
    root, epoch, packageView, compact, dirs, expanded, tree, filtered, filterMode,
    setFilteredTree, loadIfMissing, projectCount: projectRoots?.length ?? 1,
  });

  /**
   * 用可见层级对齐新建和重命名行。NC 结构视图摊平的 `src` 不占缩进。
   */
  const depthOf = (path: string) => {
    if (!path || path === root) return 0;
    const rel = path.slice(root.length).replace(/^[\\/]/, "");
    return rel.split(/[\\/]/).filter(Boolean).length + ncDepthOffset(root, path, hoist);
  };

  /** 从目录列表取实际名称，展开状态和滚动才能命中树渲染使用的路径。 */
  const reveal = useTreeReveal({
    root,
    epoch,
    projectRoots: projects,
    packageRoots,
    resolveRoots,
    ensure,
    load,
    setExpandedPaths,
    filterMode,
    setFilteredTree,
  });

  return { dirs, expanded, marks, mode: filtered?.mode ?? null, setMode, load, expand, toggle, toggleRow, depthOf, reveal, packageRoots, packageIndexes, invalidatePackages: invalidate, canCollapse, collapseBranches };
}
