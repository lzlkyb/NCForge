import { owningRoot } from "./projectRoots";
import { getSession } from "./workspaceSession";

/**
 * 「全部」类构建动作（清理/重编/重建索引）的作用工程根。
 *
 * 多工程 v2 的规则是「操作对象 = 焦点文件所属工程」。这些命令以前一律按会话根，
 * 于是看着 A 工程的文件点「清理并重编全部模块」，编的是会话根那一个 —— 界面上
 * 一切正常，产物却在别处。
 *
 * 没打开任何文件、或归属快照还没就绪时返回 `undefined`：后端回落会话根，
 * 与改造前完全一致，不会把动作弄丢。
 */
export function buildScopeRoot(): string | undefined {
  const { activePath, root } = getSession();
  if (!activePath || !root) return undefined;
  return owningRoot(activePath, root) ?? undefined;
}
