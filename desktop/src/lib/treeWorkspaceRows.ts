import type { LinkedProject } from "./linkedProjects";

/**
 * 树顶的工程行（v2：后端序的保真投影）。
 *
 * 后端 `workspace_projects` 已经排好序（闭包顺序 → 用户导入顺序 → 主工程兜底殿后，
 * 按工程根去重，见 `workspace_projects::merge`），这里**不再重排**：
 * 🔴 v2 起没有「当前工程」身份，顺序是用户对「谁在前」的唯一感知，前端任何
 * 「主工程强制第一」都是把身份概念偷运回来。之前那两处（unshift + primaryRow
 * 兜底）随范围档一起删除——闭包恒以主工程领头、merge ③ 又保证主工程恒在，
 * 它们在任何路径上都走不到。
 *
 * 保留的只有两件纯投影该做的事：丢掉 root 为 null 的条目（目录不在盘上，
 * 展开只会报错）、按工程根去重（后端换口径、老版本、或缓存里混进旧数据时，
 * 树顶不能出现重复行）。
 */
export function workspaceRows(projects: LinkedProject[]): LinkedProject[] {
  const out: LinkedProject[] = [];
  const seen = new Set<string>();
  for (const p of projects) {
    if (!p.root) continue;
    const key = rootKey(p.root);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

/** 工程根比较键：Windows 大小写不敏感、分隔符与尾斜杠不计（与后端 `same_root` 同口径）。 */
function rootKey(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}
