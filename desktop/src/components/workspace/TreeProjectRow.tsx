import { memo, useContext, type MouseEvent as ReactMouseEvent } from "react";
import { TreeSvnContext } from "./TreeSvnContext";
import { pathKey, svnCountDescription, svnCountTitle } from "../../lib/treeSvn";
import { WorkspaceGlyph } from "./WorkspaceGlyph";
import { ProblemBadge, problemDescription } from "./ProblemBadge";
import type { ProblemMark } from "../../lib/problemMarks";
import type { ProjectBadge } from "./TreeProjectRows";

/**
 * 多工程树里的工程根行。
 *
 * v4（Eclipse Package Explorer 口径）：工程行**彼此同构**——没有「当前」徽标、
 * 没有高亮加粗。行的修饰只有与编译范围的关系徽标（依赖 / 已提前 / 工作区 /
 * 无 .classpath / 已停用），范围工程自己那行不带徽标。
 *
 * 编译 / SVN / 元数据的范围在标题栏说明行（视图级设置）表达；「正在看哪个工程」
 * 看状态栏 owner chip。SVN 计数只出现在范围工程行——provider 只拿得到范围 root
 * 的统计，别的行不是 0、是没统计。
 *
 * 与目录行分开：工程根不是磁盘上的普通目录，它还有来路徽标；
 * 单工程时两个视图都不渲染这一行（层级与磁盘一致，切换视图不再整体差一格）。
 */
export const TreeProjectRow = memo(function TreeProjectRow({
  name,
  path,
  id,
  level,
  open,
  selected,
  scope,
  scopeName,
  badge,
  problem,
  onToggle,
  onContextMenu,
}: {
  name: string;
  path: string;
  id: string;
  level: number;
  open: boolean;
  selected: boolean;
  /** 是否是编译 / SVN / 元数据范围工程：title 与 SVN 计数只认它。 */
  scope: boolean;
  /** 范围工程名：同级工程行 title 里「范围 = X」用。 */
  scopeName: string;
  /** 与编译范围的关系徽标；null = 范围工程自己那行，不带徽标。 */
  badge: ProjectBadge | null;
  /** 范围工程根下（含更深层）的编译问题合计。 */
  problem?: ProblemMark;
  onToggle: (path: string) => void;
  onContextMenu: (e: ReactMouseEvent, path: string, isDir: boolean) => void;
}) {
  const count = useContext(TreeSvnContext).directories.get(pathKey(path));
  return (
    <div
      className="wb-row wb-row-project"
      data-kind="project"
      id={id}
      role="treeitem"
      tabIndex={-1}
      aria-level={level}
      aria-selected={selected}
      aria-expanded={open}
      aria-label={name}
      aria-description={[scope ? svnCountDescription(count) : null, problemDescription(problem)].filter(Boolean).join(" · ") || undefined}
      data-scope={scope || undefined}
      data-selected={selected || undefined}
      onClick={() => onToggle(path)}
      onContextMenu={(e) => onContextMenu(e, path, true)}
      title={
        scope
          ? `${path}\n编译 / SVN / 元数据范围 = 这个工程（标题栏说明行同名）`
          : `${path}\n同级工程：可浏览、可打开、可编辑；不参与编译（范围 = ${scopeName}）`
      }
    >
      <WorkspaceGlyph name="right" size={14} className="wb-row-icon wb-row-disclosure" />
      <WorkspaceGlyph name="project" tone="slate" />
      <span className="wb-row-name">{name}</span>
      {badge && (
        <span className="wb-project-badge" data-tone={badge.tone}>
          {badge.text}
        </span>
      )}
      {scope && !!count?.total && (
        <span className="wb-svn-count" data-tone={count.worst} title={svnCountTitle(count, "project")} aria-hidden="true">
          {count.total}
        </span>
      )}
      <ProblemBadge mark={problem} path={path} name={name} scope="branch" tabStop={selected} />
    </div>
  );
});
