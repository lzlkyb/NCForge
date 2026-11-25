import { memo, useContext, type MouseEvent as ReactMouseEvent } from "react";
import { TreeSvnContext } from "./TreeSvnContext";
import { pathKey, svnCountDescription, svnCountTitle } from "../../lib/treeSvn";
import { WorkspaceGlyph } from "./WorkspaceGlyph";
import { ProblemBadge, problemDescription } from "./ProblemBadge";
import type { ProblemMark } from "../../lib/problemMarks";
import type { ProjectBadge } from "../../lib/linkedProjects";

/**
 * 多工程树里的工程根行。
 *
 * v2（0.6.0）：工程行**彼此同构**——没有「当前 / 范围」身份，没有高亮加粗。
 * 行的修饰只有功能徽标（无 .classpath / 来路，见 `lib/linkedProjects::projectBadgeOf`）；
 * SVN 计数按 provider 有没有这个根的统计摆（批次 B 起每个导入工程各有自己的 wc
 * 计数，现在只有会话根扫过，别行不是 0、是还没统计）。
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
  /** 功能徽标（无 .classpath / 来路）；null = 兜底行，不带徽标。 */
  badge: ProjectBadge | null;
  /** 该工程根下（含更深层）的编译问题合计。 */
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
      data-selected={selected || undefined}
      onClick={() => onToggle(path)}
      onContextMenu={(e) => onContextMenu(e, path, true)}
      title={`${path}\n可浏览、可打开、可编辑（读写白名单已放宽到全部显示工程）`}
    >
      <WorkspaceGlyph name="right" size={14} className="wb-row-icon wb-row-disclosure" />
      <WorkspaceGlyph name="project" tone="slate" />
      <span className="wb-row-name">{name}</span>
      {badge && (
        <span className="wb-project-badge" data-tone={badge.tone}>
          {badge.text}
        </span>
      )}
      {!!count?.total && (
        <span className="wb-svn-count" data-tone={count.worst} title={svnCountTitle(count, "project")} aria-hidden="true">
          {count.total}
        </span>
      )}
      <ProblemBadge mark={problem} path={path} name={name} scope="branch" tabStop={selected} />
    </div>
  );
});
