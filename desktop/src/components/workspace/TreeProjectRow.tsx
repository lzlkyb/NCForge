import { memo, useContext, type MouseEvent as ReactMouseEvent } from "react";
import { TreeSvnContext } from "./TreeSvnContext";
import { pathKey, svnCountDescription, svnCountTitle } from "../../lib/treeSvn";
import { WorkspaceGlyph } from "./WorkspaceGlyph";
import { ProblemBadge, problemDescription } from "./ProblemBadge";
import type { ProblemMark } from "../../lib/problemMarks";

/**
 * 多工程树里的工程根行。
 *
 * 当前工程带「当前」标记：编译 / SVN / 搜索（当前范围）都只作用于它，
 * 别的工程是可浏览、只读的——点文件会先问要不要切换工作区。
 *
 * 与目录行分开：工程根不是磁盘上的普通目录，它还有来路徽标与「当前」语义；
 * 单工程时两个视图都不渲染这一行（层级与磁盘一致，切换视图不再整体差一格）。
 */
export const TreeProjectRow = memo(function TreeProjectRow({
  name,
  path,
  id,
  level,
  open,
  selected,
  current,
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
  current: boolean;
  /** 非当前工程显示来路（依赖 / 已提前 / 无 .classpath）；当前工程显示「当前」。 */
  badge: string;
  /** 当前工程根下（含更深层）的编译问题合计。 */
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
      aria-description={[svnCountDescription(count), problemDescription(problem)].filter(Boolean).join(" · ") || undefined}
      data-current={current || undefined}
      data-selected={selected || undefined}
      onClick={() => onToggle(path)}
      onContextMenu={(e) => onContextMenu(e, path, true)}
      title={
        current
          ? `${path}\n当前工程：编译 / SVN 作用于它`
          : `${path}\n关联工程：只读浏览，写操作请先切换工作区`
      }
    >
      <WorkspaceGlyph name="right" size={14} className="wb-row-icon wb-row-disclosure" />
      <WorkspaceGlyph name="project" tone="slate" />
      <span className="wb-row-name">{name}</span>
      <span className="wb-project-badge" data-current={current || undefined}>
        {badge}
      </span>
      {!!count?.total && (
        <span className="wb-svn-count" data-tone={count.worst} title={svnCountTitle(count, "project")} aria-hidden="true">
          {count.total}
        </span>
      )}
      <ProblemBadge mark={problem} path={path} name={name} scope="branch" tabStop={selected} />
    </div>
  );
});
