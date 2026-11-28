/**
 * NC 模块边界：**工程根下的第一级目录**就是模块（`bill` / `gl` / `aim`）。
 *
 * 与后端 `compile::module_of` 是同一条规则。放在前端只为一件事：右键菜单要显示
 * 「编译模块 bill」这个名字，而不是让用户点一个不知道会编什么的「编译」。
 *
 * 三条必须与后端一致的边界（对 `moduleOf` 这个**单根**版本而言）：
 * - 路径不在 `root` 底下 → `null`。
 * - `root` 自己（或与 `root` 同级的文件）→ `null`，根不是一个模块。
 * - 前缀相同但不同目录（`C:\w\newar-备份`）→ `null`：`root` 后面必须紧跟分隔符。
 *
 * 🔴 v2 起编译按**归属工程根**算（`compile_roots::ProjectRoots`），不是会话根。
 * 外部一律用 `moduleOfOwned`：它先按导入清单最长匹配找到文件所属工程，再用那个
 * 工程的根算模块名。直接调 `moduleOf(sessionRoot, ...)` 会把兄弟工程的文件判成
 * `null` —— 后端明明编得了，前端却把编译入口藏了。
 */
import { owningRoot } from "./projectRoots";

const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");

/**
 * `dir`（**目录**，文件请先取 `dirName`）属于哪个模块；不在工作区里返回 `null`。
 */
export function moduleOf(root: string, dir: string): string | null {
  if (!root || !dir) return null;
  const r = norm(root);
  const d = norm(dir);
  if (d.length <= r.length + 1) return null;
  if (d.slice(0, r.length).toLowerCase() !== r.toLowerCase()) return null;
  if (d[r.length] !== "/") return null;
  const seg = d.slice(r.length + 1).split("/")[0];
  return seg || null;
}

/**
 * `dir`（**目录**，文件请先取 `dirName`）在它**所属工程**里的模块名。
 *
 * 归属取 `projectRoots::owningRoot`（导入清单多根最长匹配），拿到归属根后再用
 * `moduleOf`。快照还没就绪 / 清单已作废时 `owningRoot` 回落「只有会话根」，
 * 即 v2 之前的单根行为 —— 不会比改造前更差，只是暂时认不出兄弟工程。
 *
 * ⚠️ 快照是模块级变量，**发布时不触发 React 重渲染**。渲染期调用方必须已经
 * 订阅了会随文件变化的输入（`activePath` / 菜单目标等）：用户要打开兄弟工程的
 * 文件，前提是树里已经显示了它，那时快照早已就绪；真正有风险的是「只读 root
 * 且从不重渲染」的组件，别那样用。事件回调里调用则没有这个问题。
 */
export function moduleOfOwned(dir: string, sessionRoot: string | null | undefined): string | null {
  if (!dir || !sessionRoot) return null;
  const owner = owningRoot(dir, sessionRoot);
  return owner ? moduleOf(owner, dir) : null;
}
