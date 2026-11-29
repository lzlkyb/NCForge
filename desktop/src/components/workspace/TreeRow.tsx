import { memo, useContext, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { CodeSvnBadge } from "./CodeSvnBadge";
import { svnStatusLabel } from "../../lib/svn";
import { TreeSvnContext } from "./TreeSvnContext";
import { useTreeCommitAuthor } from "./TreeCommitAuthors";
import { treeFileKind, type JavaTreeKind } from "../../lib/treeFileKind";
import { pathKey, svnCountDescription, svnCountTitle } from "../../lib/treeSvn";
import { WorkspaceGlyph } from "./WorkspaceGlyph";
import { TreeTypeMarker } from "./TreeTypeMarker";
import { ProblemBadge, problemDescription } from "./ProblemBadge";
import { WorkspaceFileName } from "./WorkspaceFileName";
import type { EncodingMark } from "../../lib/workspace";
import type { ProblemMark } from "../../lib/problemMarks";

/**
 * 文件树的一行。目录行与文件行分开：两者的选中/激活语义不同
 * （目录只有 data-selected，文件还有 data-active = 编辑器里正打开的那个）。
 *
 * **全部 `memo`**：光标在编辑器里移动、编译状态翻转、SVN 徽标刷新这些都不该
 * 让几百上千行重渲染。props 全是原始值，`FileTree` 那边把回调做成了稳定引用
 * （`handlers` 的一次性外壳 + ref 取最新实现），所以比较真的能命中。
 */

export const TreeDirRow = memo(function TreeDirRow({
  name,
  path,
  id,
  level,
  open,
  selected,
  padLeft,
  parent,
  bc,
  sourceRoot,
  packageDir,
  problem,
  onToggle,
  onContextMenu,
}: {
  name: string;
  path: string;
  /** 树容器的 `aria-activedescendant` 指向它。 */
  id: string;
  level: number;
  open: boolean;
  selected: boolean;
  padLeft: number;
  /** 这一行所在的目录：展开/收起要连父目录一起看（压缩链）。 */
  parent: string;
  /** 业务组件名（`manifest.xml` 登记过才有）：非空时目录后面打 BC 徽章。 */
  bc?: string;
  sourceRoot?: boolean;
  packageDir?: boolean;
  /** 这个目录下（含更深层）的编译问题合计。 */
  problem?: ProblemMark;
  onToggle: (path: string, parent: string) => void;
  onContextMenu: (e: ReactMouseEvent, path: string, isDir: boolean) => void;
}) {
  const count = useContext(TreeSvnContext).directories.get(pathKey(path));
  const testRoot = sourceRoot && /(?:^|[\\/])test$/i.test(path);
  const kind = sourceRoot ? "source" : packageDir ? "package" : "folder";
  const split = sourceRoot ? name.indexOf("/") : packageDir ? name.lastIndexOf(".") + 1 : 0;
  // 扁平包视图里子包是同级的独立行，本行只报「本包几个」，否则数字会比展开的多。
  const shown = count ? (packageDir ? count.own : count.total) : 0;
  const countTitle = count ? svnCountTitle(count, packageDir ? "package" : "dir") : undefined;
  return (
    <div
      className="wb-row"
      data-kind={kind}
      id={id}
      role="treeitem"
      tabIndex={-1}
      aria-level={level}
      aria-selected={selected}
      style={{ "--wb-tree-pad": `${padLeft}px` } as CSSProperties}
      data-selected={selected || undefined}
      onClick={() => onToggle(path, parent)}
      onContextMenu={(e) => onContextMenu(e, path, true)}
      aria-expanded={open}
      aria-label={name}
      aria-description={[testRoot && "测试源码根", svnCountDescription(count), problemDescription(problem)].filter(Boolean).join(" · ") || undefined}
      title={sourceRoot ? path : name}
    >
      <WorkspaceGlyph name="right" size={14} className="wb-row-icon wb-row-disclosure" />
      {/* 目录统一天蓝（DBX / Seti 口径），源码根用青以示区别；改造前是 slate，和普通文件挤在一起。 */}
      <WorkspaceGlyph name={sourceRoot ? "source" : packageDir ? "package" : "folder"} tone={sourceRoot ? "teal" : "sky"} />
      <span className="wb-row-name" data-split={split > 0 || undefined}>
        {split > 0 ? <><span className="wb-row-prefix">{name.slice(0, split)}</span><span className="wb-row-tail">{name.slice(split)}</span></> : name}
      </span>
      {testRoot && <span className="wb-tree-test-badge" title="测试源码根" aria-hidden="true">T</span>}
      {bc && (
        // 两个字母足够区分：满屏 60 个模块里，「哪些是 manifest 登记的业务组件」是
        // 唯一需要一眼看出的信息，完整说明放 title。
        <span
          className="wb-bc-badge"
          title={`业务组件：${bc}\n由工程根的 manifest.xml（BusinessComponet）登记`}
        >
          BC
        </span>
      )}
      {!!shown && (
        <span className="wb-svn-count" data-tone={count?.worst} title={countTitle} aria-hidden="true">{shown}</span>
      )}
      <ProblemBadge mark={problem} path={path} name={name} scope={packageDir ? "package" : "branch"} tabStop={selected} />
    </div>
  );
});

export const TreeFileRow = memo(function TreeFileRow({
  name,
  path,
  id,
  level,
  active,
  selected,
  mark,
  javaKind,
  compactType,
  problem,
  memberExpanded,
  onToggleMembers,
  bookmarks,
  padLeft,
  onOpen,
  onPin,
  onContextMenu,
}: {
  name: string;
  path: string;
  id: string;
  level: number;
  active: boolean;
  selected: boolean;
  mark: EncodingMark | undefined;
  javaKind?: JavaTreeKind;
  compactType?: boolean;
  /** 这个文件自己的编译问题。 */
  problem?: ProblemMark;
  memberExpanded?: boolean;
  onToggleMembers?: (path: string) => void;
  /** 这个文件里的书签条数（0 = 不打点）。 */
  bookmarks: number;
  padLeft: number;
  onOpen: (path: string) => void;
  /** 双击：把预览标签固定下来。 */
  onPin?: (path: string) => void;
  onContextMenu: (e: ReactMouseEvent, path: string, isDir: boolean) => void;
}) {
  const svn = useContext(TreeSvnContext).files.get(pathKey(path));
  const commit = useTreeCommitAuthor(path, svn);
  const kind = treeFileKind(name, javaKind);
  const localStatus = svn === "M" && compactType ? "有未提交的本地修改" : svn && svnStatusLabel[svn];
  const problems = problemDescription(problem);
  const status = (problem || (!compactType && svn)) && <span className="wb-tree-file-status">
    {!compactType && svn && <CodeSvnBadge status={svn} />}
    <ProblemBadge mark={problem} path={path} name={name} tabStop={selected} compact={compactType} />
  </span>;
  return (
    <div
      className="wb-row"
      data-file
      data-kind={kind.id}
      id={id}
      role="treeitem"
      tabIndex={-1}
      aria-level={level}
      aria-selected={selected}
      aria-current={active || undefined}
      aria-expanded={memberExpanded}
      aria-label={name}
      aria-description={[kind.label, commit?.detail, localStatus, problems].filter(Boolean).join(" · ")}
      style={{ "--wb-tree-pad": `${padLeft}px` } as CSSProperties}
      data-active={active || undefined}
      data-selected={selected || undefined}
      onClick={() => onOpen(path)}
      onDoubleClick={() => onPin?.(path)}
      onContextMenu={(e) => onContextMenu(e, path, false)}
      title={[name + " · " + kind.label, commit?.detail, localStatus && "SVN · " + localStatus, problems, mark && encodingHint(mark)].filter(Boolean).join("\n")}
    >
      {onToggleMembers && <span className="wb-file-disclosure" title={memberExpanded ? "收起 Java 成员" : "展开 Java 成员"}
        onClick={e => { e.stopPropagation(); onToggleMembers(path); }} onDoubleClick={e => e.stopPropagation()}>
        <WorkspaceGlyph name="right" size={12} />
      </span>}
      <span className="wb-tree-file-label">
        <TreeTypeMarker kind={kind} compact={compactType}
          overlay={compactType && svn ? <CodeSvnBadge status={svn} overlay /> : undefined} />
        {compactType && status}
        <WorkspaceFileName name={name} className="wb-row-name" />
        {bookmarks > 0 && <span className="wb-bookmark-mark" title={`${bookmarks} 条书签（F11 在光标处加/去）`} />}
        {mark && <span className="wb-enc-badge" title={encodingHint(mark)}>U8</span>}
      </span>
      {commit && <span className="wb-tree-commit" title={commit.detail} aria-hidden="true">
        <span className="wb-tree-author" data-tone={commit.tone}>{commit.author}</span>
        {commit.time && <span className="wb-tree-commit-time">{commit.time}</span>}
      </span>}
      {!compactType && status}
    </div>
  );
});

/** 树里的说明行：加载中 / 读取失败 / 空目录。 */
export const TreeRowNote = memo(function TreeRowNote({
  children,
  padLeft,
  tone,
  title,
}: {
  children: ReactNode;
  padLeft: number;
  tone?: "bad";
  title?: string;
}) {
  return (
    <div className="wb-row-note" data-tone={tone} style={{ paddingLeft: padLeft }} title={title}>
      {children}
    </div>
  );
});

/**
 * 树上 `UTF-8!` 的悬停说明：说清「为什么标」以及「谁的产物是对的」。
 * 用原生 title（多行用 \n 分隔），不值得为一行提示再写一套浮层。
 */
export function encodingHint(m: EncodingMark): string {
  const where = m.registered ? `登记为 ${m.registered}` : "没有登记";
  return [
    `这个文件是 UTF-8，但 Eclipse 编码偏好里${where}，Eclipse 会按工程默认的 GBK 读。`,
    "用 Eclipse 编译时，里面的中文字符串常量会变成乱码；NCForge 按 UTF-8 处理，产物是对的。",
  ].join("\n");
}
