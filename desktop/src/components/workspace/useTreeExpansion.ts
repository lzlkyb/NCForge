import { useCallback, type Dispatch, type SetStateAction } from "react";
import { workspaceEpoch } from "../../lib/workspaceEpoch";
import { chainFor, chainOpen } from "../../lib/treeCompact";
import { setTree, type TreeDirState, type TreeState } from "../../lib/workspaceSession";

export type TreeFilterMode = "problems" | "changes";
export interface FilteredExpansion {
  root: string;
  mode: TreeFilterMode;
  expanded: Set<string>;
}

interface ExpansionDeps {
  root: string;
  epoch: number;
  packageView: boolean;
  compact: boolean;
  dirs: Record<string, TreeDirState>;
  /** 当前视图实际使用的展开态（筛选态优先）。 */
  expanded: Set<string>;
  tree: TreeState;
  filtered: FilteredExpansion | null;
  filterMode: { current: TreeFilterMode | null };
  setFilteredTree: Dispatch<SetStateAction<FilteredExpansion | null>>;
  loadIfMissing: (path: string) => Promise<void>;
  /** 关联工程数：单工程时根不占行、也不能被折叠。 */
  projectCount: number;
}

/**
 * 展开态的读改写。
 *
 * 单独成块（组件体量门禁）也是因为它有一条容易踩的规则：**两个视图各存一份**
 * `expanded` / `expandedPackages`。共用一份的话，在包视图里展开的包路径回到
 * 文件视图后没有任何一行对得上，树看起来"自己变了"。
 *
 * 筛选视图（只看改动 / 只看问题）再单独存一份：退出筛选时要能回到原分支。
 */
export function useTreeExpansion({
  root,
  epoch,
  packageView,
  compact,
  dirs,
  expanded,
  tree,
  filtered,
  filterMode,
  setFilteredTree,
  loadIfMissing,
  projectCount,
}: ExpansionDeps) {
  const setExpandedPaths = useCallback((paths: string[], open: boolean, mode = filterMode.current) => {
    if (workspaceEpoch() !== epoch) return;
    const update = (previous: Set<string>) => {
      if (paths.every(path => previous.has(path) === open)) return previous;
      const next = new Set(previous);
      for (const path of paths) {
        if (open) next.add(path);
        else next.delete(path);
      }
      return next;
    };
    // 筛选视图复用目录缓存，展开状态独立于完整文件树。
    if (mode) {
      setFilteredTree(previous => {
        if (previous?.root !== root || previous.mode !== mode) return previous;
        const next = update(previous.expanded);
        return next === previous.expanded ? previous : { ...previous, expanded: next };
      });
      return;
    }
    setTree(t => {
      // 两个视图各存一份：切换后不会把对方组织方式里的路径当成"已展开"。
      if (packageView) {
        const base = t.expandedPackages ?? t.expanded;
        const next = update(base);
        return next === base ? t : { ...t, expandedPackages: next };
      }
      const next = update(t.expanded);
      return next === t.expanded ? t : { ...t, expanded: next };
    });
  }, [epoch, root, packageView, filterMode, setFilteredTree]);

  const expand = (path: string) => setExpandedPaths([path], true);

  // 根行只在多工程树里出现；单工程两个视图都不占一行，所以根必须保持展开。
  const keepRootOpen = projectCount <= 1;
  const hasBranches = (paths: Set<string>) => paths.size > (keepRootOpen && paths.has(root) ? 1 : 0);
  const canCollapse = hasBranches(tree.expanded) || hasBranches(tree.expandedPackages ?? tree.expanded)
    || (filtered !== null && hasBranches(filtered.expanded));
  const collapseBranches = useCallback(() => {
    if (workspaceEpoch() !== epoch) return;
    const next = new Set(keepRootOpen ? [root] : []);
    // 筛选态有独立的展开记录，两处一起收起，退出筛选时才不会恢复旧分支。
    // 两个视图也一起收：用户点的是「全部折叠」，不是「折叠当前视图」。
    setFilteredTree(previous => previous?.root === root ? { ...previous, expanded: next } : previous);
    setTree(t => t.root === root ? { ...t, expanded: next, expandedPackages: new Set(next) } : t);
  }, [epoch, keepRootOpen, root, setFilteredTree]);

  /**
   * 展开 / 收起一行。压缩模式下要动整条链：只删链尾的话，上一层在 `expanded` 里还开着，
   * 下一帧又被 `chainOpen` 判成展开，看起来像「点了没反应」。
   */
  const toggleRow = (path: string, parent: string | null) => {
    const chain = compact
      ? chainFor(path, parent, dirs)
      : { nodes: [path], label: path, tail: path };
    const open = chainOpen(chain, expanded);
    setExpandedPaths(chain.nodes, !open);
    if (!open) void loadIfMissing(chain.tail);
  };

  const toggle = (path: string) => {
    const isOpen = expanded.has(path);
    setExpandedPaths([path], !isOpen);
    // 展开且还没加载过（或上次加载失败）才请求
    if (!isOpen) void loadIfMissing(path);
  };

  return { expand, toggle, toggleRow, setExpandedPaths, collapseBranches, canCollapse, keepRootOpen };
}
