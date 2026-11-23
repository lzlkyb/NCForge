import { Fragment, memo } from "react";
import { TreeProjectRow } from "./TreeProjectRow";
import { TreeRows, type TreeRowsCtx } from "./TreeRows";
import { originLabel, type LinkedProject } from "../../lib/linkedProjects";
import { baseName } from "../../lib/workspace";
import { treeRowId as rowId } from "../../lib/treeNav";
import { diagnosticPathKey } from "../../lib/diagnosticScope";

const samePath = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** 徽标档位：描边/底色在 `workspace.css` 的 `.wb-project-badge[data-tone]`。 */
export type ProjectBadgeTone = "ws" | "nocp" | "off";

export interface ProjectBadge {
  text: string;
  tone?: ProjectBadgeTone;
}

/**
 * 徽标说的是「这个工程和编译范围的关系」，不是工程自身的属性（设计稿 v4 卡 2）。
 *
 * 判定顺序即优先级：已停用 → **范围工程不带徽标** → 无 .classpath → 来路。
 * 「无 .classpath」是新增的一条：没有 `.classpath` 的工作区候选要说清楚，
 * 而不是含糊的「工作区」。同一个 EyePortal，范围 = newar 时是「工作区」；
 * 范围换成它自己，那行就不带徽标——同 Eclipse，普通工程行没有任何修饰。
 */
export function badgeOf(p: LinkedProject, root: string): ProjectBadge | null {
  if (p.disabled) return { text: "已停用", tone: "off" };
  if (p.root && samePath(p.root, root)) return null;
  if (!p.hasClasspath) return { text: "无 .classpath", tone: "nocp" };
  return { text: originLabel(p.origin), tone: p.origin === "workspace" ? "ws" : undefined };
}

/**
 * 多工程树的顶层：每个工程各占一行，展开后才是它的目录。
 *
 * 从 `FileTree` 抽出来是为了守住 300 行门禁；这里只有「工程行 + 递归子树」，
 * 菜单、键盘、自动定位仍归 `FileTree`。
 *
 * v4：工程行彼此同构——没有「当前」徽标/高亮/加粗，编译 / SVN 范围是**视图级**
 * 设置（标题栏说明行），「正在看哪个工程」看状态栏 owner chip。
 */
export const TreeProjectRows = memo(function TreeProjectRows({
  projects,
  root,
  ctx,
}: {
  projects?: LinkedProject[];
  /** 编译范围根：这一行不带徽标，也是 title 里「范围 = X」的 X。 */
  root: string;
  ctx: TreeRowsCtx;
}) {
  const rows = projects?.flatMap(p => p.root ? [{ path: p.root, name: p.name, badge: badgeOf(p, root) }] : []) ?? [];
  if (!rows.length) rows.push({ path: root, name: baseName(root) || root, badge: null });
  const scopeName = rows.find(({ path }) => samePath(path, root))?.name ?? (baseName(root) || root);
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
            scope={samePath(path, root)}
            scopeName={scopeName}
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
