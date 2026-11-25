import { Fragment, memo } from "react";
import { TreeProjectRow } from "./TreeProjectRow";
import { TreeRows, type TreeRowsCtx } from "./TreeRows";
import { projectBadgeOf, type LinkedProject, type ProjectBadge } from "../../lib/linkedProjects";
import { baseName } from "../../lib/workspace";
import { treeRowId as rowId } from "../../lib/treeNav";
import { diagnosticPathKey } from "../../lib/diagnosticScope";

export type { ProjectBadge };

/**
 * 多工程树的顶层：每个工程各占一行，展开后才是它的目录。
 *
 * 从 `FileTree` 抽出来是为了守住 300 行门禁；这里只有「工程行 + 递归子树」，
 * 菜单、键盘、自动定位仍归 `FileTree`。
 *
 * v2（0.6.0）：**没有任何工程拥有「当前 / 范围」身份**——行彼此同构、无高亮、
 * 不排特殊位置，顺序 = 后端 `workspace_projects` 给的顺序（闭包 → 导入顺序）。
 * 徽标只有两档（无 .classpath / 来路），见 `lib/linkedProjects::projectBadgeOf`；
 * 编译 / SVN / 索引按**焦点文件所属工程**走（批次 B/C 落地），「正在看哪个
 * 工程」看状态栏 owner chip。
 */
export const TreeProjectRows = memo(function TreeProjectRows({
  projects,
  root,
  ctx,
}: {
  projects?: LinkedProject[];
  /** 会话根：只在清单为空时兜底占一行（保证空态可用），不参与徽标判定。 */
  root: string;
  ctx: TreeRowsCtx;
}) {
  const rows: { path: string; name: string; badge: ProjectBadge | null }[] =
    projects?.flatMap(p => p.root ? [{ path: p.root, name: p.name, badge: projectBadgeOf(p) }] : []) ?? [];
  if (!rows.length) rows.push({ path: root, name: baseName(root) || root, badge: null });
  return (
    <>
      {rows.filter(({ path, name }) => ctx.filter(name, path, true, "project")).map(({ path, name, badge }) => (
        <Fragment key={path}>
          <TreeProjectRow
            name={name}
            path={path}
            id={rowId(path)}
            level={1}
            open={ctx.expanded.has(path)}
            selected={ctx.selectedPath === path}
            badge={badge}
            problem={ctx.problemPaths.get(diagnosticPathKey(path))}
            onToggle={ctx.onProjectToggle}
            onContextMenu={ctx.onContextMenu}
          />
          {ctx.expanded.has(path) && <TreeRows dir={path} depth={1} ctx={ctx} />}
        </Fragment>
      ))}
    </>
  );
});
