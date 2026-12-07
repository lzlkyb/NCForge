// 文件树的行渲染（从 FileTree 抽出来的）。
//
// 抽出来的原因：FileTree 还要管菜单、键盘、筛选、自动定位，行渲染本身（含递归与
// 压缩中间包）就有 70 行；两者混在一起会顶爆单文件 300 行的门禁。
//
// 递归保留树节点；大目录的固定高兄弟行分批跳过屏幕外排版。
import { useJavaTreeKinds } from "../../hooks/useJavaTreeKinds";
import type { ProblemMark } from "../../lib/problemMarks";
import { diagnosticPathKey } from "../../lib/diagnosticScope";
import { memo, useCallback, useMemo, type MouseEvent as ReactMouseEvent } from "react";
import { javaKindOfSymbol } from "../../lib/treeFileKind";
import { hasJavaMembers, type TreeMembers, type JavaTreeMember } from "../../lib/javaTreeMembers";
import { JavaMemberRows } from "./JavaMemberRows";
import { TreeEditRow } from "./TreeEditRow";
import { treeRowInset } from "./treeRowInset";
import { TreeDirRow, TreeRowNote } from "./TreeRow";
import { ActiveTreeFileRow } from "./TreeActivePath";
import { treeRowChunks } from "./TreeRowChunks";
import { useTreeRowWindow } from "./useTreeRowWindow";
import { treeWindowable } from "../../lib/treeWindowRange";
import { TreeCommitAuthors } from "./TreeCommitAuthors";
import { filePathKey, joinPath, type EncodingMark } from "../../lib/workspace";
import { chainOpen, dirChain } from "../../lib/treeCompact";
import { bcBadge, type ComponentIndex } from "../../lib/ncManifest";
import { packageChildren, packageCompact, sourceForPath, type PackageRoots, type PackageIndexes } from "../../lib/packageTree";
import { treeRowId as rowId } from "../../lib/treeNav";
import { pathKey } from "../../lib/treeSvn";
import type { TreeDirState } from "../../lib/workspaceSession";
import type { EditState } from "./useTreeEdit";

// kids（packageChildren+filter）按「items/filter/dirs/roots/indexes 引用 + hoist」缓存：
// 选中态/编辑态变化会重建 ctx 触发整树重渲，但这些依赖不变 → 命中缓存，免每键重算
// O(展开目录×items) 的包展开+筛选。引用用 WeakMap 发 id，避免持住大数组。
// 缓存跟随目录状态释放；按路径强引用会把已关闭工程的文件列表永久留在模块里。
const kidCache = new WeakMap<TreeDirState, { dir: string; deps: string; kids: ReturnType<typeof packageChildren> }>();
/** 非 ok 态共用的空数组：`useCallback` 的依赖引用必须稳定，否则窗口 hook 每次渲染都重算。 */
const NO_KIDS: ReturnType<typeof packageChildren> = [];
const kidRefIds = new WeakMap<object, number>();
let kidNextId = 1;
function kidRefId(o: object | null | undefined): number {
  if (!o) return 0;
  let id = kidRefIds.get(o);
  if (id === undefined) {
    id = kidNextId++;
    kidRefIds.set(o, id);
  }
  return id;
}
function cachedKids(dir: string, state: Extract<TreeDirState, { status: "ok" }>, ctx: TreeRowsCtx): ReturnType<typeof packageChildren> {
  const hoist = ctx.hoist(dir);
  const deps = `${kidRefId(state.items)}|${kidRefId(ctx.filter)}|${kidRefId(ctx.dirs)}|${kidRefId(ctx.packageRoots)}|${kidRefId(ctx.packageIndexes)}|${hoist ? 1 : 0}`;
  const hit = kidCache.get(state);
  if (hit && hit.dir === dir && hit.deps === deps) return hit.kids;
  const kids = packageChildren(dir, state.items, { hoist, dirs: ctx.dirs }, ctx.packageRoots, ctx.packageIndexes)
    .filter(({ dir: from, item, label, kind }) => ctx.filter(label ?? item.name, joinPath(from, item.name), item.isDir, kind));
  kidCache.set(state, { dir, deps, kids });
  return kids;
}

export interface TreeRowsCtx {
  dirs: Record<string, TreeDirState>;
  expanded: Set<string>;
  selectedPath: string | null;
  marks: Record<string, EncodingMark>;
  /** 文件 → 书签条数，键已归一（`bookmarkPathKey`）。 */
  bookmarkCounts: Map<string, number>;
  /** 名字筛选（speed search）；空时恒真。 */
  filter: (name: string, path: string, isDir: boolean, kind?: string) => boolean;
  problemPaths: ReadonlyMap<string, ProblemMark>;
  problemPackages: ReadonlyMap<string, ProblemMark>;
  packageView: boolean;
  showCommitAuthors: boolean;
  /** 压缩中间包：单链目录合成一行；关掉时每层各占一行。 */
  compact: boolean;
  packageRoots?: PackageRoots;
  packageIndexes?: PackageIndexes;
  members?: TreeMembers;
  onToggleMembers: (path: string) => void;
  onOpenMember: (path: string, member: JavaTreeMember) => void;
  /**
   * 这一层是不是「工程根下的业务组件模块」——只按目录位置与 manifest 判断，
   * 与任何显示偏好无关（徽章与摊平都问它）。
   */
  isBcModule: (dir: string) => boolean;
  /**
   * 这一层的子目录要不要摊平 `src`（NC 结构视图）。
   *
   * 判断放在 `FileTree`（那里才知道 pref、manifest 与工程根），这里只负责执行，
   * 与 `treeNav.flattenTree` 走同一份 `visibleChildren`。
   */
  hoist: (dir: string) => boolean;
  /** 业务组件索引（`manifest.xml`）：工程根下同名的模块目录打「业务组件」徽章。 */
  bcNames: ComponentIndex;
  editing: EditState | null;
  editError: string | null;
  busy: boolean;
  /** 展开 / 收起一条压缩链（tail 是链尾，parent 是链所在的目录）。 */
  onToggle: (tail: string, parent: string) => void;
  /** 展开 / 收起一个关联工程的根（多工程树；不走压缩链）。 */
  onProjectToggle: (path: string) => void;
  /** 包索引读取失败后的「重试」：重新扫这个源码根。 */
  onReloadPackages: (source: string) => void;
  /** 点开一个文件：选中它并请求打开（合并成一个稳定回调，行组件才能 memo）。 */
  onActivate: (path: string) => void;
  onPin?: (path: string) => void;
  onContextMenu: (e: ReactMouseEvent, path: string, isDir: boolean) => void;
  onCommitEdit: (value: string) => void;
  onCancelEdit: () => void;
}

function EditRow({ ctx, depth }: { ctx: TreeRowsCtx; depth: number }) {
  const st = ctx.editing;
  if (!st) return null;
  return (
    <TreeEditRow
      initial={st.initial}
      placeholder={st.placeholder}
      selectStem={st.mode === "rename"}
      isDir={st.isDir}
      padLeft={ctx.packageView ? treeRowInset(depth, true, !st.isDir) : st.padLeft}
      packageView={ctx.packageView}
      error={ctx.editError}
      busy={ctx.busy}
      onSubmit={ctx.onCommitEdit}
      onCancel={ctx.onCancelEdit}
    />
  );
}

/** 渲染 `dir` 这一层；目录展开时递归渲染下一层。 */
export const TreeRows = memo(function TreeRows({ dir, depth, ctx }: { dir: string; depth: number; ctx: TreeRowsCtx }) {
  const state = ctx.dirs[dir];
  const javaKinds = useJavaTreeKinds(dir, state);
  // 窗口 hook 必须在所有早退分支之前：loading→ok 之间 hooks 数量不能变（否则 React #310）。
  // kids 在非 ok 态是共享空数组，useCallback 的依赖引用才稳定。
  const kids = state?.status === "ok" ? cachedKids(dir, state, ctx) : NO_KIDS;
  const source = sourceForPath(ctx.packageRoots, dir);
  const variableHeight = useMemo(() => {
    if (source === dir && ctx.packageIndexes?.get(dir) == null) return true;
    if (ctx.editing?.parent === dir) return true;
    return kids.some(({ dir: from, item, label }) => {
      const full = joinPath(from, item.name);
      if (!item.isDir) return !!ctx.members?.has(full) || !!(ctx.editing?.mode === "rename" && ctx.editing.target &&
        filePathKey(ctx.editing.target) === filePathKey(full));
      const chain = dirChain(ctx.compact && packageCompact(ctx.packageRoots, full, ctx.packageIndexes), full, label ?? item.name, ctx.dirs);
      return chainOpen(chain, ctx.expanded) || !!(ctx.editing?.mode === "rename" && ctx.editing.target &&
        filePathKey(ctx.editing.target) === filePathKey(ctx.packageView ? chain.tail : full));
    });
  }, [kids, dir, source, ctx.editing, ctx.members, ctx.compact, ctx.packageRoots, ctx.packageIndexes, ctx.dirs, ctx.expanded, ctx.packageView]);
  // 展开的子树不是一行高：只让这一层回退到自然布局，叶目录继续窗口化。
  // 成员行也只影响所属目录；行内 SVN 作者信息不改变高度。
  const windowable = treeWindowable(kids.length, variableHeight);
  const indexOfRow = useCallback(
    (path: string) => kids.findIndex(({ dir: from, item }) => joinPath(from, item.name) === path),
    [kids],
  );
  // 关联工程在上方展开也会移动本层，整树快照改变时使缓存坐标失效。
  const win = useTreeRowWindow(kids.length, windowable, indexOfRow, ctx);
  const visibleKids = win.end - win.start >= kids.length ? kids : kids.slice(win.start, win.end);

  const rows: JSX.Element[] = [];
  const notePad = treeRowInset(depth, ctx.packageView, true);
  const creating = ctx.editing && ctx.editing.mode !== "rename" && ctx.editing.parent === dir;

  // 新建的输入行出现在该目录内容的最前面
  if (creating) rows.push(<EditRow key={`edit-${dir}`} ctx={ctx} depth={depth} />);
  if (!state || state.status === "loading") {
    rows.push(
      <TreeRowNote key={`${dir}#l`} padLeft={notePad}>
        加载中…
      </TreeRowNote>,
    );
    return <>{rows}</>;
  }
  if (state.status === "error") {
    rows.push(
      <TreeRowNote key={`${dir}#e`} padLeft={notePad} tone="bad" title={state.message}>
        读取失败：{state.message}
      </TreeRowNote>,
    );
    return <>{rows}</>;
  }

  if (source === dir && ctx.packageIndexes?.get(dir) === undefined) {
    rows.push(<TreeRowNote key={`${dir}#index`} padLeft={notePad}>正在整理包列表…</TreeRowNote>);
  } else if (source === dir && ctx.packageIndexes?.get(dir) === null) {
    rows.push(
      <TreeRowNote key={`${dir}#index-error`} padLeft={notePad}>
        包列表读取失败，已按目录显示。
        <button type="button" className="wb-tree-note-action" onClick={() => ctx.onReloadPackages(dir)}>重试</button>
      </TreeRowNote>,
    );
  } else if (kids.length === 0 && !creating) {
    rows.push(
      <TreeRowNote key={`${dir}#0`} padLeft={notePad}>
        {state.items.length === 0 ? "（空目录）" : "没有匹配的项"}
      </TreeRowNote>,
    );
  }

  const renameTarget = ctx.editing?.mode === "rename" ? ctx.editing.target : undefined;
  for (const { dir: from, item, label, kind } of visibleKids) {
    const full = joinPath(from, item.name);
    // A compacted package is edited at its visible row, even when the target is the chain tail.
    const chain = item.isDir ? dirChain(ctx.compact && packageCompact(ctx.packageRoots, full, ctx.packageIndexes), full, label ?? item.name, ctx.dirs) : null;
    const visiblePath = ctx.packageView && chain ? chain.tail : full;
    if (renameTarget && filePathKey(renameTarget) === filePathKey(visiblePath)) {
      rows.push(<EditRow key={`rename-${visiblePath}`} ctx={ctx} depth={depth} />);
      continue;
    }
    if (chain) {
      const open = chainOpen(chain, ctx.expanded);
      // 只有工程根下这一层才是 NC 的模块目录；再深就是包/目录，名字对上了也不是组件
      const bc = ctx.isBcModule(full) ? bcBadge(item.name, ctx.bcNames) : undefined;
      rows.push(
        <TreeDirRow
          key={chain.tail}
          name={chain.label}
          path={chain.tail}
          id={rowId(chain.tail)}
          level={depth + 1}
          open={open}
          selected={ctx.selectedPath === chain.tail}
          padLeft={treeRowInset(depth, ctx.packageView, false)}
          parent={from}
          bc={bc}
          sourceRoot={kind === "source"}
          packageDir={kind === "package"}
          problem={(kind === "package" ? ctx.problemPackages : ctx.problemPaths).get(diagnosticPathKey(chain.tail))}
          onToggle={ctx.onToggle}
          onContextMenu={ctx.onContextMenu}
        />,
      );
      if (open) rows.push(<TreeRows key={`${chain.tail}-kids`} dir={chain.tail} depth={depth + 1} ctx={ctx} />);
    } else {
      const canExpand = !!ctx.members && hasJavaMembers(full);
      const members = ctx.members?.get(full);
      const types = members?.status === "ready" ? members.rows.filter(row => row.depth === 0) : undefined;
      const javaKind = types ? (types.length === 1 ? javaKindOfSymbol(types[0].kind) : undefined) : javaKinds[item.name];
      rows.push(
        <ActiveTreeFileRow
          key={full}
          name={item.name}
          path={full}
          id={rowId(full)}
          level={depth + 1}
          selected={ctx.selectedPath === full}
          mark={ctx.marks[full]}
          javaKind={javaKind}
          problem={ctx.problemPaths.get(diagnosticPathKey(full))}
          compactType={ctx.packageView}
          memberExpanded={canExpand ? !!members : undefined}
          onToggleMembers={canExpand ? ctx.onToggleMembers : undefined}
          bookmarks={ctx.bookmarkCounts.get(pathKey(full)) ?? 0}
          padLeft={notePad}
          onOpen={ctx.onActivate}
          onPin={ctx.onPin}
          onContextMenu={ctx.onContextMenu}
        />,
      );
      if (members) rows.push(<JavaMemberRows key={`${full}-symbols`} state={members} depth={depth + 1}
        selected={ctx.selectedPath} onJump={member => ctx.onOpenMember(full, member)} />);
    }
  }
  const fileDirs = ctx.showCommitAuthors ? new Set(kids.filter(({ item }) => !item.isDir).map(({ dir: from }) => from)) : undefined;
  return <TreeCommitAuthors dirs={fileDirs}><div ref={win.ref} role="presentation" className="wb-tree-branch" data-enter={depth > 0 && rows.length <= 40 || undefined}>
    {win.spacerTop > 0 && <div className="wb-tree-window-gap" style={{ height: win.spacerTop }} aria-hidden="true" />}
    {/* 已切片的窗口不再分块；chunk key 随首行变化会卸载仍在视口中的重叠行。 */}
    {windowable ? rows : treeRowChunks(rows)}
    {win.spacerBottom > 0 && <div className="wb-tree-window-gap" style={{ height: win.spacerBottom }} aria-hidden="true" />}
  </div></TreeCommitAuthors>;
});
