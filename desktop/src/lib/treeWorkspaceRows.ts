import { baseName } from "./workspace";
import type { LinkedProject } from "./linkedProjects";

/**
 * 树顶的工程行（Eclipse Package Explorer 口径）。
 *
 * 后端 `workspace_projects` 已经排好序（主工程第一、工作区候选按目录名、按工程根去重），
 * 这里再做一遍是**前端兜底**：后端换口径、老版本、或缓存里混进旧数据时，树顶不能出现
 * 重复行，更不能没有当前工程。判据与后端 `workspace_projects::merge` 对齐：
 * 只保留 root 非空的条目（目录不在盘上，展开只会报错）。
 *
 * 🔴 **保序**：以入参顺序为准，只把主工程挪到第一行。不要在这里排序——顺序是用户对
 * 「谁在前」的唯一感知，而后端已经按「闭包顺序 → 目录名」排过了。
 */
export function workspaceRows(projects: LinkedProject[], root: string): LinkedProject[] {
  const out: LinkedProject[] = [];
  const seen = new Set<string>();
  for (const p of projects) {
    if (!p.root) continue;
    const key = rootKey(p.root);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  if (!root) return out;
  const at = out.findIndex((p) => p.root && rootKey(p.root) === rootKey(root));
  if (at > 0) out.unshift(...out.splice(at, 1));
  // 主工程压根不在列表里（后端兜底漏了）：补一行，否则树顶没有当前工程
  else if (at < 0) out.unshift(primaryRow(root));
  return out;
}

/** 后端漏了主工程兜底时补的一行。正常不会走到——`merge` 已经保证。 */
function primaryRow(root: string): LinkedProject {
  return {
    name: baseName(root) || root,
    root,
    origin: "primary",
    depth: 0,
    exported: false,
    classDirs: [],
    disabled: false,
    hasClasspath: false,
  };
}

/** 工程根比较键：Windows 大小写不敏感、分隔符与尾斜杠不计（与后端 `same_root` 同口径）。 */
function rootKey(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}
