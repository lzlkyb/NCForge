import type { CompileResult } from "./compile";
import { diagnosticPathKey } from "./diagnosticScope";
import { moduleOfOwned } from "./ncModule";
import { owningRoot } from "./projectRoots";
import { dirName } from "./workspace";

export function captureCompileSources(tabs: readonly { path: string; mtimeMs?: number }[] = []): Record<string, number> {
  return Object.fromEntries(tabs.filter(t => !t.path.includes("://") && Number.isFinite(t.mtimeMs)).map(t => [diagnosticPathKey(t.path), t.mtimeMs!]));
}
/** Capture before awaiting the compiler: a save during compilation must not make an older disk result look current. */
export function stampCompileResult(result: CompileResult, captured: Record<string, number>, root: string | null, files?: readonly string[], atMs = Date.now()): CompileResult {
  const targets = files ? new Set(files.map(diagnosticPathKey)) : null;
  const modules = result.modules?.length ? new Set(result.modules.filter(m => m.status !== "skipped" && m.status !== "blocked").map(m => m.module.toLowerCase())) : null;
  // 🔴 范围判据跟编译本身同口径：任一**显示工程**内的文件都算，不是只看会话根，
  // 否则兄弟工程的源码永远进不了快照（保存后会被误判成「结果已过期」）。
  // 清单未就绪时 `owningRoot` 回落「只有会话根」，与改造前的 `startsWith(root)` 等价。
  const inScope = (path: string): boolean => {
    if (targets) return targets.has(path);
    if (!root) return true;
    if (!owningRoot(path, root)) return false;
    return modules ? modules.has(moduleOfOwned(dirName(path), root)?.toLowerCase() ?? "") : true;
  };
  const sourceSnapshots = Object.fromEntries(Object.entries(captured).filter(([path]) => inScope(path)).map(([path, mtimeMs]) => [path, { mtimeMs, atMs }]));
  return { ...result, completedAtMs: atMs, sourceSnapshots };
}
export function mergeCompileSnapshots(previous: CompileResult, next: CompileResult, touched: (path: string) => boolean): Partial<CompileResult> {
  if (!previous.sourceSnapshots && !next.sourceSnapshots) return {};
  return { sourceSnapshots: { ...Object.fromEntries(Object.entries(previous.sourceSnapshots ?? {}).filter(([path]) => !touched(path))), ...next.sourceSnapshots } };
}

export function compileSourceChanged(tab: { path: string; dirty?: boolean; eolChanged?: boolean; mtimeMs?: number }, result?: CompileResult | null): boolean {
  const snapshot = result?.sourceSnapshots?.[diagnosticPathKey(tab.path)];
  return !!(tab.dirty || tab.eolChanged || snapshot && snapshot.mtimeMs !== tab.mtimeMs);
}
