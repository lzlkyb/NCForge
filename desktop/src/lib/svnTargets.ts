import { keyOf, type ChangeItem } from "./svn";
import { workspaceProjects } from "./treeProjects";

/**
 * SVN 写操作的「目标根」判据（F8，多工程）。
 *
 * v2 之前判据是「会话根没变 + epoch 没动」：切走工程就让在途提交作废。多工程下
 * 这个判据不成立——扫描覆盖全部工程、写命令的目标根显式入参，切会话根不再是
 * 丢弃在途操作的理由。新判据：**操作目标所属的工程根仍在导入清单内**
 * （用户把它移出导入管理 = 明示不要再动它，此时收手是用户意图，不是异常）。
 */

/** 目标根被移出导入清单：静默收手（用户主动移的），不当异常弹。 */
export class SvnTargetGoneError extends Error {
  constructor() {
    super("工程已不在导入清单内，本次操作已停止，请在导入管理里重新添加该工程");
    this.name = "SvnTargetGoneError";
  }
}

/** 清单取不到（命令失败 / 返回异常）：停手并明说，绝不猜「应该在」就放行。 */
export class SvnTargetUnknownError extends Error {
  constructor() {
    super("无法确认工程导入清单，本次操作已停止，请稍后重试");
    this.name = "SvnTargetUnknownError";
  }
}

/**
 * 导入清单的短缓存。写链路一次要判几回（预检 7 处 + 写后复核），每回都发 IPC
 * 没必要；4 秒足够覆盖一次提交，又不至于让「刚移出就还能提交」的窗口拖到下一轮。
 */
let cache: { at: number; roots: string[] } | null = null;
const TTL_MS = 4_000;

/** 导入清单保存后立刻调：清掉缓存，下一回判定就是新清单。 */
export const resetSvnTargetRoots = () => { cache = null; };

/** 当前导入清单里的工程根（原始路径）。取不到返回 null（调用方据此区分「不在清单」与「不知道」）。 */
export async function svnTargetRoots(): Promise<string[] | null> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.roots;
  let list: unknown;
  try { list = await workspaceProjects(); } catch { return null; }
  if (!Array.isArray(list)) return null;
  const roots = list
    .map((p) => (p && typeof p === "object" ? (p as { root?: unknown }).root : null))
    .filter((r): r is string => typeof r === "string" && r.length > 0);
  cache = { at: Date.now(), roots };
  return roots;
}

/** 目标根仍在导入清单内才放行；否则抛 `SvnTargetGoneError` / `SvnTargetUnknownError`。 */
export async function assertSvnTarget(root: string): Promise<void> {
  const roots = await svnTargetRoots();
  if (roots === null) throw new SvnTargetUnknownError();
  const key = keyOf(root);
  if (!roots.some((r) => keyOf(r) === key)) throw new SvnTargetGoneError();
}

/**
 * 「路径 → 归属工程根」索引：面板手里只有 ChangeItem（带 root），写路径要按它
 * 分组。取不到条目时回退 fallback（会话根）——流式条目与最终结果都带 root，
 * 兜底只为不炸。
 */
export function svnRootIndex(items: readonly ChangeItem[], fallback: string): (path: string) => string {
  const byKey = new Map<string, string>();
  for (const it of items) {
    if (!it?.root) continue;
    const key = keyOf(it.path);
    if (!byKey.has(key)) byKey.set(key, it.root);
  }
  return (path: string) => byKey.get(keyOf(path)) ?? fallback;
}

export interface SvnRootGroup { root: string; paths: string[]; }

/**
 * 按归属根分组（保持首次出现顺序）。
 *
 * SVN 不能跨工作副本一批提交（后端会整批拒绝），分组是写路径的前提；
 * 撤销同理按根各备份各的。
 */
export function groupBySvnRoot(paths: readonly string[], rootOf: (path: string) => string): SvnRootGroup[] {
  const groups = new Map<string, SvnRootGroup>();
  for (const path of paths) {
    const root = rootOf(path);
    const key = keyOf(root);
    const group = groups.get(key);
    if (group) group.paths.push(path);
    else groups.set(key, { root, paths: [path] });
  }
  return [...groups.values()];
}
