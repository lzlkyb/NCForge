import { memo, useMemo, useState } from "react";
import { Icon } from "../ui/icon";
import { toast } from "../ui/toast";
import { baseName, dirName } from "../../lib/workspace";
import { copyText } from "../../lib/utils";
import { compileSourceChanged } from "../../lib/compileFreshness";
import { moduleOfOwned } from "../../lib/ncModule";
import { useWorkspaceSelector } from "../../lib/workspaceSession";
import type { CompileDiagnostic, CompileResult, Problem } from "../../lib/compile";
import { filterProblems, formatProblems, groupProblems, problemKey, type ProblemFilter, type UnifiedProblem } from "../../lib/problemList";
import { problemsAtPath, scopeProblems, type DiagnosticScope, type ProblemPathScope } from "../../lib/diagnosticScope";
import { ProblemRow, ProblemCause } from "./ProblemRow";
import { ProblemDiagnostics } from "./ProblemDiagnostics";
import { SourceContextPreview } from "./SourceContextPreview";
import "../../diagnostic-workspace.css";

interface Props {
  problems: UnifiedProblem[];
  /** Cross-project build explanations remain independent of the error count and severity filter. */
  diags: CompileDiagnostic[];
  running: boolean;
  compiled: boolean;
  pathFilter?: string | null;
  pathFilterScope?: ProblemPathScope;
  onClearPathFilter?: () => void;
  root?: string | null;
  activePath?: string | null;
  result?: CompileResult | null;
  onOpenProblem: (p: Problem) => void;
  onOpenAt: (path: string, line: number, push?: boolean, column?: number) => void;
}
const FILTERS: { key: ProblemFilter; label: string }[] = [{ key: "all", label: "全部" }, { key: "error", label: "错误" }, { key: "warning", label: "警告" }, { key: "info", label: "提示" }];

export const ProblemsView = memo(function ProblemsView({ problems, diags, running, compiled, pathFilter = null, pathFilterScope = "file", onClearPathFilter, root = null, activePath = null, result, onOpenProblem, onOpenAt }: Props) {
  const [filter, setFilter] = useState<ProblemFilter>("all");
  const [grouped, setGrouped] = useState(false);
  const [scope, setScope] = useState<DiagnosticScope>("project");
  const [selection, setSelection] = useState<{ key: string; root: string | null } | null>(null);
  // 只在工程根变化时使选择失效；同工程刷新诊断后按稳定 key 找回新对象。
  if (selection && selection.root !== root) setSelection(null);
  const selectedKey = selection?.root === root ? selection.key : null;
  const setSelected = (problem: UnifiedProblem | null) => setSelection(problem ? { key: problemKey(problem), root } : null);
  const tabs = useWorkspaceSelector(s => s.tabs);
  const currentModule = root && activePath ? moduleOfOwned(dirName(activePath), root) : null;
  const scoped = useMemo(() => pathFilter ? problemsAtPath(problems, pathFilter, pathFilterScope) : scopeProblems(problems, scope, root, activePath), [problems, pathFilter, pathFilterScope, scope, root, activePath]);
  const shown = useMemo(() => filterProblems(scoped, filter), [scoped, filter]);
  const groups = useMemo(() => groupProblems(shown), [shown]);
  const preview = selectedKey === null ? null : shown.find(p => problemKey(p) === selectedKey) ?? null;
  const changed = tabs.filter(t => compileSourceChanged(t, result));
  const open = (p: UnifiedProblem) => {
    if (p.column !== undefined) onOpenAt(p.path, p.line, true, p.column);
    else if (p.source === "inspect") onOpenAt(p.path, p.line);
    else onOpenProblem({ file: p.path, line: p.line, severity: p.severity === "info" ? "warning" : p.severity, message: p.message });
  };
  // 根因单独一行挂在错误下面（B4）：包一层容器只是为了让「行 + 说明」成组，
  // 不动 `.dw-problem-row` 自己的 flex 布局——那一行还有预览按钮，改布局会牵动面板宽度
  const row = (p: UnifiedProblem, key: string) => <div key={key} className="dw-problem-item"><ProblemRow problem={p} selected={selectedKey === problemKey(p)} onOpen={() => open(p)} onPreview={() => setSelected(selectedKey === problemKey(p) ? null : p)} /><ProblemCause message={p.message} /></div>;
  const clearFilter = () => { setScope("project"); onClearPathFilter?.(); };
  return <div className="dw-problems-shell">
    {/* 严重度 / 范围 / 新鲜度 / 分组 / 复制合成一行：之前三条常驻横条把 275px 面板吃掉近 1/3。 */}
    <div className="dw-problem-scopes" role="toolbar" aria-label="问题列表工具">
      {problems.length > 0 && FILTERS.map(f => { const n = f.key === "all" ? scoped.length : scoped.filter(p => p.severity === f.key).length; return <button key={f.key} type="button" className="wb-pfilter" data-active={filter === f.key || undefined} title={`只看${f.label}（${n} 条）`} onClick={() => setFilter(f.key)}>{f.label}{n > 0 && <span className="wb-pfilter-n">{n}</span>}</button>; })}
      <label>范围 <select aria-label="问题范围" value={scope} disabled={!!pathFilter} onChange={event => { setScope(event.target.value as DiagnosticScope); setSelected(null); }}>
        <option value="project">工程结果</option><option value="module" disabled={!currentModule}>当前模块{currentModule ? ` · ${currentModule}` : ""}</option><option value="file" disabled={!activePath}>当前文件</option>
      </select></label>
      {pathFilter && <span className="dw-problem-path"><Icon name="file" size={16} /><span className="wb-prow-msg">仅看 <b title={pathFilter}>{baseName(pathFilter)}</b> 的问题</span><span className="wb-pfilter-n">{scoped.length}</span><button type="button" className="wb-status-btn" title="清除路径过滤，显示整个工程的问题" onClick={clearFilter}>显示全部文件</button></span>}
      <span className="dw-problem-sp" />
      {changed.length > 0 && compiled && <span className="dw-problem-stale" title="编译读取磁盘版本；未保存草稿或编译后再次保存的文件需要重新编译确认。">{changed.length} 个文件需核对新版本</span>}
      <span className="dw-problem-freshness">{compiled ? result?.completedAtMs ? `编译结果 ${new Date(result.completedAtMs).toLocaleTimeString()}` : "最近一次编译结果" : "代码检查与编译问题"}</span>
      {problems.length > 0 && <>
        <button type="button" className="wb-status-btn" data-active={grouped || undefined} title="按文件分组显示" onClick={() => setGrouped(g => !g)}>按文件分组</button>
        <button type="button" className="wb-status-btn inline-flex items-center gap-1" title={`复制当前列表（${shown.length} 条）`} disabled={!shown.length} onClick={() => void copyText(formatProblems(shown), () => toast(`已复制 ${shown.length} 条问题`, "success"), () => toast("复制失败：剪贴板不可用", "error"))}><Icon name="copy" size={16} aria-hidden="true" />复制全部</button>
      </>}
    </div>
    <div className="wb-panel-body">
      {running && <div className="wb-panel-note" role="status">正在编译…上次结果保留供查看</div>}
      {!running && !compiled && !problems.length && !pathFilter && <div className="wb-panel-note">还没有编译过。点「编译」后这里列出问题。</div>}
      {compiled && !problems.length && !diags.length && !pathFilter && <div className="wb-panel-note">没有发现问题</div>}
      {pathFilter && !scoped.length && <div className="wb-panel-note">{pathFilterScope === "file" ? "该文件没有问题了" : "该分支没有问题了"}<button type="button" className="wb-status-btn" onClick={() => { setScope("project"); onClearPathFilter?.(); }}>显示全部文件</button></div>}
      {!pathFilter && problems.length > 0 && !scoped.length && <div className="wb-panel-note">当前范围没有问题<button type="button" className="wb-status-btn" onClick={() => setScope("project")}>查看工程结果</button></div>}
      {scoped.length > 0 && !shown.length && <div className="wb-panel-note">没有符合筛选的问题<button type="button" className="wb-status-btn" onClick={() => setFilter("all")}>显示全部</button></div>}
      {grouped ? groups.map(g => <div key={g.path}><div className="wb-pgroup-head" title={g.path}>{baseName(g.path)}<span className="wb-pgroup-n">{g.items.length}</span></div>{g.items.map((p, i) => row(p, `${g.path}|${p.line}|${i}`))}</div>) : shown.map((p, i) => row(p, `${p.path}|${p.line}|${i}`))}
      <ProblemDiagnostics diags={diags} />
      {problems.some(p => p.source === "inspect" || p.alsoInspected) && <div className="wb-panel-note">代码检查来自 jdt.ls，只覆盖打开着的文件（{problems.filter(p => p.source === "inspect" || p.alsoInspected).length} 条）</div>}
    </div>
    {preview && <SourceContextPreview path={preview.path} line={preview.line} identity={root} onOpen={() => open(preview)} onClose={() => setSelected(null)} />}
  </div>;
});
