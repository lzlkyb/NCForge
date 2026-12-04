import { filePathKey } from "./workspace";
import type { TabMeta } from "./workspaceSession";

/**
 * 恢复标签期间，当前会话是否「被用户动过」。
 *
 * 旧实现数 session 变更次数（`changes > 1`），但 `openFile` 自己就会发两次通知
 * （一次加标签、一次改 editorGroups/激活项），于是**恢复自己的副作用**被当成
 * 用户干预：只恢复 activePath 那一个，其余标签壳全部不追加，随后持久化又把
 * 快照回写成 1 个 —— 重启真的丢标签。
 *
 * 改成按内容判断：只要出现「既不是这次要恢复的路径、也不是恢复开始时已有的标签」，
 * 才是用户打开了别的文件。用户切到（或手动点开）正在恢复的那批文件不算干预，
 * 壳照补，焦点由调用方单独保护。
 */
export function restoreDrifted(
  before: readonly TabMeta[],
  after: readonly TabMeta[],
  restoring: Iterable<string>,
): boolean {
  const known = new Set<string>();
  for (const tab of before) known.add(filePathKey(tab.path));
  const allowed = new Set<string>();
  for (const path of restoring) allowed.add(filePathKey(path));
  return after.some((tab) => {
    const key = filePathKey(tab.path);
    return !allowed.has(key) && !known.has(key);
  });
}
