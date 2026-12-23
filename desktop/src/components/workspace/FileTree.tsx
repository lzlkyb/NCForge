import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  lazy,
  Suspense,
} from "react";
import { ContextMenu } from "./ContextMenu";
import { TreeHeader } from "./TreeHeader";
import { TreeDeleteConfirm, TreeFilterNotice, TreeViewFilters } from "./TreeChrome";
import { TreeRows, type TreeRowsCtx } from "./TreeRows";
import { TreeSvnContext } from "./TreeSvnContext";
import { PackageDependencies } from "./PackageDependencies";
import { TreeProjectRows } from "./TreeProjectRows";
import { TreeActivePath } from "./TreeActivePath";
import { NcHomeTree } from "./NcHomeTree";
import { useTreeViewFilter } from "./useTreeViewFilter";
import { useTreeViewRestore } from "./useTreeViewRestore";
import { TreeQuickFilter } from "./TreeQuickFilter";
import { useTreeFilterState, TOGGLE_CHANGES_EVENT } from "../../lib/treeFilter";
import { useTreeMembers } from "../../hooks/useTreeMembers";
import { useTreeLoad } from "./useTreeLoad";
import { useTreeHandlers } from "./useTreeHandlers";
import { useTreeActions } from "./useTreeActions";
import { useTreeKeyboard } from "./useTreeKeyboard";
import { packageCompact, packageDepthOffset } from "../../lib/packageTree";
import { useNcComponents } from "../../hooks/useNcComponents";
import { useProblemMarks, useProblemTreeFilter } from "../../hooks/useProblemMarks";
import { useTreeLocate } from "../../hooks/useTreeLocate";
import { registerCommands } from "../../lib/commandRegistry";
import { useViewActive } from "../../lib/viewActivity";
import { flattenTree, treeRowId as rowId } from "../../lib/treeNav";
import { countBookmarks, useBookmarks } from "../../lib/bookmarks";
import { useCompactPackages, useNcStructure, usePackageView, useRevealMode, useSvnAuthor } from "../../lib/treeViewPrefs";
import { isUnderPath } from "../../lib/treeProjects";
import { workspaceRows } from "../../lib/treeWorkspaceRows";
import type { LinkedProject } from "../../lib/linkedProjects";

const TreeSvnHistory = lazy(() => import("./TreeSvnHistory"));

interface Props {
  root: string;
  /**
   * 工作区工程清单（含当前，Eclipse Package Explorer 口径）：**树顶行源**。
   *
   * 多于一个时树把各工程并排显示；不给或只有一个时保持原样（根目录本身不占行）。
   */
  workspaceProjects?: LinkedProject[];
  activePath: string | null;
  onOpen: (path: string, pos?: { line: number; column: number }) => void;
  onOpenNcHome?: (uri: string) => Promise<boolean>;
  /** 双击文件：固定预览标签。 */
  onPin?: (path: string) => void;
  /** 新建文件成功，调用方负责打开它。 */
  onCreated: (path: string) => void;
  /** 重命名成功，调用方负责把已打开的标签挪到新路径。 */
  onRenamed: (oldPath: string, newPath: string) => void;
  /** 删除完成，传入被删的路径（目录只给目录本身，子项由调用方按前缀判断）。 */
  onDeleted: (paths: string[]) => void;
  /** 当前已打开的标签，删除确认里要提示会影响几个。 */
  openPaths: string[];
  /** 编译某路径所属的模块（右键「编译模块 X」）；不依赖活动标签。 */
  onCompileModule: (path: string) => void;
  /** 清理模块产物 / 清理并重编（确认框在调用方）。 */
  onCleanModule?: (path: string, module: string) => void;
  onRebuildModule?: (path: string, module: string) => void;
}

/**
 * 目录和 Java 成员按展开加载，避免首次打开大工程时预读全部源码。
 * 文件夹展开态和缓存放在 workspaceSession，切换侧栏后仍可复用。
 */
export function FileTree({ root, workspaceProjects, activePath, onOpen, onOpenNcHome, onPin, onCreated, onRenamed, onDeleted, openPaths, onCompileModule, onCleanModule, onRebuildModule }: Props) {
  const viewActive = useViewActive();
  const [selected, setSelected] = useState<{ path: string; isDir: boolean } | null>(null);
  const [ncHomeOpen, setNcHomeOpen] = useState(false);
  const [filter, setFilter, filterOpen, closeFilter] = useTreeFilterState(root);
  const problemMarks = useProblemMarks();
  const compact = useCompactPackages();
  const ncStructure = useNcStructure();
  const packageView = usePackageView();
  const { commitScope } = useContext(TreeSvnContext);
  const svnAuthor = useSvnAuthor();
  const showCommitAuthors = packageView && svnAuthor && !!commitScope;
  const revealMode = useRevealMode();
  // 树顶行源：工作区工程清单（v2：顺序 = 后端 merge 序，主工程无身份、不强制第一），
  // 不是依赖闭包——`newar` 的 `.classpath` 一条 `/X` 引用都没有，闭包里只有它自己一行。
  const rows = useMemo(() => workspaceRows(workspaceProjects ?? []), [workspaceProjects]);
  const multi = rows.length > 1;
  // 稳定引用：它进了 useTreeLoad.reveal 的依赖，每帧换新会让自动定位反复触发
  const rootRows = useMemo(
    () => (multi ? rows.filter((p) => p.root).map((p) => ({ path: p.root!, label: p.name })) : []),
    [multi, rows],
  );
  const roots = useMemo(
    () => (multi ? rootRows.map((r) => r.path) : [root]),
    [multi, rootRows, root],
  );
  const bookmarks = useBookmarks(root);
  // manifest.xml 只用来给模块行打「业务组件」徽章、并决定 NC 结构视图摊不摊 `src`，
  // 不参与树的取数（见 lib/ncManifest / hooks/useNcComponents）
  const { bcNames, isBcModule, hoist } = useNcComponents(roots, ncStructure);
  const { dirs, expanded, marks, mode, setMode, load, expand, toggle, toggleRow, depthOf, reveal,
    packageRoots, packageIndexes, invalidatePackages, canCollapse, collapseBranches } = useTreeLoad(
    root,
    compact,
    roots,
    hoist, packageView, activePath,
  );
  // 自动定位的引用要稳定：它进了 locate 的依赖，每帧换新会让定位反复触发
  const { pauseUntilFileChanges: pauseLocate, notice, dismissNotice, locateExplicit } = useTreeLocate(
    reveal, activePath, revealMode, setSelected, viewActive,
  );
  const toggleProject = (path: string) => {
    pauseLocate();
    toggle(path);
  };
  const toggleVisibleRow = (path: string, parent: string | null) => {
    pauseLocate();
    if (packageView && packageIndexes.get(path) === null && !expanded.has(path)) void invalidatePackages([path], false, false);
    if (packageCompact(packageRoots, path, packageIndexes)) toggleRow(path, parent);
    else toggle(path);
  };
  const { members, toggle: toggleMemberRows, closeAll: closeMembers } = useTreeMembers(packageView, dirs);
  const toggleMembers = (path: string) => {
    pauseLocate();
    toggleMemberRows(path);
  };
  const toggleFileMembers = (path: string) => {
    setSelected({ path, isDir: false });
    toggleMembers(path);
  };
  const bookmarkCounts = useMemo(() => countBookmarks(bookmarks), [bookmarks]);
  // 可写范围 = 任一显示工程根（v4：同级工程可写，后端白名单同步放宽）
  const isEditable = useCallback(
    (path: string) => roots.some((r) => isUnderPath(path, r)),
    [roots],
  );
  const { editing, editError, busy, beginRename, cancelEdit, commitEdit,
    pendingDelete, askDelete, confirmDelete, cancelDelete, startCreate,
    newJavaDialog, menu, menuItems, openMenu, closeMenu, history, closeHistory } = useTreeActions({
    root,
    dirs,
    load,
    expand,
    depthOf: path => depthOf(path) + packageDepthOffset(packageRoots, path, packageIndexes),
    selected,
    setSelected,
    isEditable,
    openPaths,
    problemPaths: problemMarks.paths,
    onOpen,
    onCompileModule,
    onCleanModule,
    onRebuildModule,
    onCreated,
    onRenamed: (from, to) => { if (packageView) invalidatePackages([from, to]); onRenamed(from, to); },
    onDeleted: paths => { if (packageView) invalidatePackages(paths); onDeleted(paths); },
    onEntryCreated: path => { if (packageView) invalidatePackages([path]); },
  });

  // ---- 键盘与筛选 ----

  const textAndProblemFilter = useProblemTreeFilter(filter, mode === "problems", problemMarks);
  const { filterFn, treeList, toggleMode, scrollToTop, changeCount } = useTreeViewFilter(mode, setMode, textAndProblemFilter);
  // 底部「改动 N」点一下就切到只看改动；只有代码页可见时才响应。
  useEffect(() => {
    const h = () => { if (viewActive) toggleMode("changes"); };
    window.addEventListener(TOGGLE_CHANGES_EVENT, h);
    return () => window.removeEventListener(TOGGLE_CHANGES_EVENT, h);
  }, [toggleMode, viewActive]);
  const rememberScroll = useTreeViewRestore(treeList, packageView, selected?.path ?? null);
  const flat = useMemo(
    () =>
      flattenTree(dirs, expanded, multi ? rootRows : root, {
        filter: filterFn,
        compact,
        projectRows: multi,
        hoist, packageRoots, packageIndexes, members: packageView ? members : undefined,
      }),
    [dirs, expanded, root, rootRows, multi, filterFn, compact, hoist, packageRoots, packageIndexes, packageView, members],
  );
  const collapseProject = canCollapse || members.size > 0;
  const collapseEnabled = !editing && (collapseProject || ncHomeOpen);
  const collapseAll = useCallback(() => {
    if (!collapseEnabled) return;
    setNcHomeOpen(false);
    if (!collapseProject) return;
    pauseLocate();
    collapseBranches();
    closeMembers();
    setSelected(selected => {
      if (!selected) return null;
      let index = flat.findIndex(row => row.path === selected.path);
      // 展平顺序中，选中项上方第一个顶层行就是折叠后仍可见的祖先。
      while (index >= 0 && flat[index].parent !== null) index--;
      const ancestor = flat[index];
      return ancestor ? { path: ancestor.path, isDir: ancestor.isDir } : null;
    });
    scrollToTop();
  }, [collapseEnabled, collapseProject, pauseLocate, collapseBranches, closeMembers, flat, scrollToTop]);
  useEffect(() => registerCommands([{
    id: "view.collapseTree", title: "全部折叠资源树", run: collapseAll, enabled: () => viewActive && collapseEnabled,
  }]), [viewActive, collapseEnabled, collapseAll]);

  // 焦点留在容器，方向键按视觉树移动。规则与经验见 useTreeKeyboard
  // （编辑态只让 Esc 走、移动后滚到可见、导航可被筛选框复用）。
  const memberPaths = useMemo(() => new Set(members.keys()), [members]);
  const keys = useTreeKeyboard({
    flat, selected, setSelected, expanded, memberPaths, editing: !!editing, cancelEdit,
    filter, filterOpen, setFilter, closeFilter, root, toggleFileMembers, toggle: toggleProject, toggleVisibleRow,
    onOpen, isEditable, beginRename, askDelete, pauseLocate,
  });

  const handlers = useTreeHandlers({
    toggleRow: toggleVisibleRow, toggle: toggleProject, onOpen, onPin, openMenu, commitEdit, cancelEdit, setSelected, isEditable, toggleMembers,
  });

  const ctx: TreeRowsCtx = useMemo(() => ({
    dirs,
    expanded,
    selectedPath: selected?.path ?? null,
    marks,
    bookmarkCounts,
    filter: filterFn,
    problemPaths: problemMarks.paths, problemPackages: problemMarks.packages,
    packageView, showCommitAuthors,
    compact, packageRoots, packageIndexes,
    hoist,
    members: packageView ? members : undefined,
    isBcModule,
    bcNames,
    editing,
    editError,
    busy,
    onReloadPackages: (source: string) => invalidatePackages([source], false, true),
    ...handlers,
  }), [dirs, expanded, selected?.path, marks, bookmarkCounts, filterFn, problemMarks.paths, problemMarks.packages,
    packageView, showCommitAuthors, compact, packageRoots, packageIndexes, hoist, members, isBcModule, bcNames, editing, editError, busy, handlers, invalidatePackages]);

  // 原生滚动条也会发出 pointerdown，程序自身滚动树时则不会。
  return (
    <>
      <TreeHeader root={root} projectCount={rows.length}
        canCollapse={collapseEnabled} onCollapseAll={collapseAll}
        onCreateFile={() => startCreate("file")} onCreateDir={() => startCreate("dir")} />
      <TreeViewFilters mode={mode} onToggle={toggleMode} />
      <TreeQuickFilter root={root} onNavigate={keys.navigate} />
      {notice && <TreeFilterNotice path={notice}
        onLocate={() => {
          // 显式定位：退出「只看改动/问题」并清掉筛选词，否则目标还是被挡住。
          closeFilter();
          setMode(null);
          locateExplicit(notice);
        }}
        onDismiss={dismissNotice} />}
      <div ref={treeList} className="wb-tree-list" data-package-view={packageView || undefined} tabIndex={-1}
        onFocus={(e) => { if (e.target === e.currentTarget) e.currentTarget.querySelector<HTMLElement>(".wb-project-tree")?.focus({ preventScroll: true }); }}
        onScroll={rememberScroll}
        onPointerDownCapture={pauseLocate}
        onWheelCapture={pauseLocate}
        onContextMenu={(e) => {
          // 空白处右键 = 对工作区根操作（新建到根下）
          if (e.target === e.currentTarget || e.target instanceof HTMLElement && e.target.classList.contains("wb-project-tree")) openMenu(e, root, true);
        }}
      >
        <TreeActivePath path={activePath}><div className="wb-project-tree" role="tree" tabIndex={0}
          aria-label={packageView ? "包资源管理器" : "文件树"}
          aria-activedescendant={selected && flat.some(row => row.path === selected.path) ? rowId(selected.path) : undefined}
          onKeyDown={keys.onKeyDown}>
          {mode === "changes" && !changeCount ? (
            <div className="wb-row-note" role="status">当前没有可显示的 SVN 改动</div>
          ) : mode === "problems" && !problemMarks.paths.size ? (
            <div className="wb-row-note" role="status">当前没有已报告的错误或警告</div>
          ) : multi ? (
            <TreeProjectRows projects={rows} root={root} ctx={ctx} />
          ) : (
            <TreeRows dir={root} depth={0} ctx={ctx} />
          )}
        </div></TreeActivePath>
        {onOpenNcHome && <NcHomeTree key={root} workspaceRoot={root} activePath={activePath}
          open={ncHomeOpen} onToggle={() => setNcHomeOpen(open => !open)} onOpen={onOpenNcHome} />}
      </div>

      {packageView && !mode && <PackageDependencies key={root} root={root} projects={rootRows} />}

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu)} onClose={closeMenu} />
      )}
      {history && <Suspense fallback={null}>
        <TreeSvnHistory path={history.path} revision={history.revision} onClose={closeHistory} />
      </Suspense>}

      <TreeDeleteConfirm pending={pendingDelete} onCancel={cancelDelete} onConfirm={() => void confirmDelete()} />
      {newJavaDialog}
    </>
  );
}
