import { invoke } from "./tauri";
import type { LinkedProject } from "./linkedProjects";
import { filePathKey } from "./workspace";

/**
 * 文件树要并排显示的工程根。
 *
 * 与 `linkedProjects()` 的区别是**不读 NC home**：树只关心工程根，而 NC home 只是
 * 类路径目录统计的来源。没配 NC home 的机器上走 `linked_projects` 会整体失败，
 * 多工程树就退化成单工程。
 */
export const treeProjects = () => invoke<LinkedProject[]>("tree_projects");

/**
 * 树顶要显示的工程清单（v2：**显示集合** = 后端 `workspace_projects::merge`——
 * `.classpath` 闭包在前 + 用户导入清单按导入序补后 + 主工程兜底；无「当前工程」身份）。
 *
 * 与 `treeProjects()` 的区别是判据：那边只有 `.classpath` 依赖闭包，`newar` 的
 * `.classpath` 一条 `/X` 引用都没有 ⇒ 闭包里只有它自己一行，导入的同级工程全丢；
 * 这边把用户显式导入的工程一并显示，顺序 = 闭包序 → 导入顺序。
 * `root` 传了先看那个工程（预演，与 `linkedProjects` 同理由）。
 */
export const workspaceProjects = (root?: string) =>
  invoke<LinkedProject[]>("workspace_projects", { root: root ?? null });

/** 只保留磁盘上存在的工程根（`.classpath` 写了但目录不在的条目没有可展开的东西）。 */
export function resolvableProjects(list: LinkedProject[]): LinkedProject[] {
  const seen = new Set<string>();
  const out: LinkedProject[] = [];
  for (const p of list) {
    if (!p.root) continue;
    const key = p.root.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

/** `path` 是否在 `root` 里（含 root 自身）。按 Windows 文件路径比较。 */
export function isUnderPath(path: string, root: string): boolean {
  const p = filePathKey(path);
  const r = filePathKey(root);
  return p === r || p.startsWith(r.endsWith("/") ? r : `${r}/`);
}

/**
 * 路径所属的工程。根互相嵌套时取**最长**的那个：`C:\w\newar` 与 `C:\w\newar\modules`
 * 同时命中时应归给更具体的工程，否则行会显示成另一个工程的文件。
 */
export function projectForPath(
  path: string,
  projects: LinkedProject[],
): LinkedProject | undefined {
  let best: LinkedProject | undefined;
  for (const p of projects) {
    if (!p.root || !isUnderPath(path, p.root)) continue;
    if (!best?.root || p.root.length > best.root.length) best = p;
  }
  return best;
}
