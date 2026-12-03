/**
 * 「路径 → 归属工程根」的前端快照（v2 B7/F12：「打开谁编译谁」的前端侧判据）。
 *
 * 后端按导入清单多根最长匹配定归属（`compile_cmds::ProjectRoots`），前端两处
 * 判据必须同口径，否则会出现「后端编得了、前端不发」或反之：
 * - `autoCompile.isAutoCompileTarget`：导入工程的文件也要自动编译；
 * - `lang`：文件归属哪个根决定它在哪个 jdt.ls 实例里（B8 多实例按根各一份）。
 *
 * 为什么是模块级快照而不是每次调 `workspaceProjects()`：这两个判据都在
 * 保存 / 打开文件的热路径上，一次 IPC 都嫌多；而清单本身有 30s TTL 缓存
 * （`useTreeProjects`），导入 / 移除会 `invalidateTreeProjects()` 广播，
 * 快照跟着重发——新鲜度由那条链保证，这里只做「读一次，到处用」。
 *
 * 零 import：单测直接 `publishProjectRoots` 造现场，不用 mock 整条 IPC 链。
 */

/** 反斜杠 → 正斜杠、去尾部斜杠、小写（Windows 路径不区分大小写）。 */
const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

let snapshot: { sessionRoot: string; roots: string[] } | null = null;

/**
 * 发布某个工作区下的工程根清单（`useTreeProjects` 取到清单后调用）。
 *
 * 会话根一定在清单里（兜底 prepend）：后端 `workspace_projects` 正常会带上它，
 * 但万一哪条链路漏了，归属判据也不能把「自己的文件」判成「不属于任何工程」。
 * `sessionRoot` 为空 = 还没有工作区：快照直接作废。
 */
export function publishProjectRoots(
  sessionRoot: string | null | undefined,
  roots: readonly (string | null | undefined)[],
): void {
  if (!sessionRoot) {
    snapshot = null;
    return;
  }
  const seen = new Set<string>();
  const dedup: string[] = [];
  for (const r of [sessionRoot, ...roots]) {
    if (!r) continue;
    const key = norm(r);
    if (seen.has(key)) continue;
    seen.add(key);
    dedup.push(r);
  }
  snapshot = { sessionRoot, roots: dedup };
}

/**
 * 清单作废（导入 / 移除后由 `invalidateTreeProjects` 调）。
 *
 * 重取期间 `owningRoot` 回落「只有会话根」——导入工程的文件会有一小段
 * （一次 IPC 的时间）不自动编译，但绝不会拿已删除的工程根去编。
 */
export function clearProjectRoots(): void {
  snapshot = null;
}

/**
 * 当前工作区已知的工程根；没有快照（还没取到 / 已作废 / 已切走）时回落成
 * 「只有会话根」——即 v2 之前的单根行为，保证清单未就绪时判据仍然可用。
 */
export function knownProjectRoots(sessionRoot: string | null | undefined): string[] {
  if (!sessionRoot) return [];
  if (snapshot && norm(snapshot.sessionRoot) === norm(sessionRoot)) return snapshot.roots;
  return [sessionRoot];
}

/**
 * 两个工程根是否同一个（大小写 / 分隔符 / 尾斜杠不敏感）。
 *
 * 归属根是清单里的原值，会话根来自配置，两边大小写可能不一致
 * （`C:\W\newar` vs `c:\w\newar`），直接 `===` 会把同一个根判成两个。
 */
export function isSameRoot(a: string, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return norm(a) === norm(b);
}

/**
 * `path` 归属的工程根（**最长匹配**）；不在任何已导入工程里返回 `null`。
 *
 * 最长匹配是必须的：`C:\w\newar` 与嵌套导入的 `C:\w\newar\modules\pminv`
 * 同时命中时，文件要归更具体的那个根——`module_of` 按归属根算模块，
 * 归错了会把一个工程的文件编进另一个工程的产物目录。
 */
export function owningRoot(path: string, sessionRoot: string | null | undefined): string | null {
  if (!path || !sessionRoot) return null;
  const f = norm(path);
  let best: string | null = null;
  let bestLen = -1;
  for (const r of knownProjectRoots(sessionRoot)) {
    const n = norm(r);
    if (!n) continue;
    if ((f === n || f.startsWith(`${n}/`)) && n.length > bestLen) {
      best = r;
      bestLen = n.length;
    }
  }
  return best;
}

/**
 * 「这一把要用哪个工程」的目标工程根：焦点文件所属工程 → 会话根。
 *
 * ⚠️ 启动配置**不再**按它分：配置存工作区级（2026-12-03，见 `lib/launchConfigs.ts`），
 * 一条配置能指任意工程。现在它只服务两件事：
 * - `LaunchConfigPicker` 的默认命名（`<工程>_<Server>`，抄 Eclipse 的约定）；
 * - `runDevelopmentFlow` 的「目标工程必须在导入清单里」（v2 F15，挡「删了工程还留着
 *   旧标签页」——清单外的目录过不了 `resolve_safe_path` 白名单）。
 *
 * 只读会话快照：`activePath` 变了必须重新算，调用方用 `useWorkspaceSelector`
 * 把它接进渲染，别在事件回调里缓存结果。
 */
export function targetProjectRoot(session: {
  root: string | null | undefined;
  activePath: string | null | undefined;
}): string | null {
  const owning = session.activePath ? owningRoot(session.activePath, session.root) : null;
  return owning ?? session.root ?? null;
}
