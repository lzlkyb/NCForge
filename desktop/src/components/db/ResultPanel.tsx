import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../ui/icon";
import { DbQueryStatus } from "./DbQueryFeedback";
import { DbQueryTrack, DbQueryWaiting } from "./DbQueryMotion";
import { useQueryMotion, useSqlQueryOperation } from "../../hooks/useQueryMotion";
import { DbErrorBox } from "./DbErrorBox";
import { PlanView } from "./PlanView";
import { RowsEntryView } from "./RowsEntryView";
import { ResultTabList, resultTabId } from "./ResultTabList";
import { ScriptRunView } from "./ScriptRunView";
import { isScriptRun, pendingTabs, scriptTabResults, scriptViewId } from "../../lib/scriptRun";
import { ResultPaneHeading } from "./ResultPaneHeading";
import { ResultViewActions } from "./ResultViewActions";
import type { ContextMenuItem } from "../workspace/ContextMenu";
import { ResultBaselineSummary } from "./ResultCompare";
import { thousands } from "../../lib/db";
import { statsText, statsTitle } from "../../lib/dbStats";
import { isRunning, ownsCursor, patchTab, rtOf, summaryOf, useDbSelector, type ResultEntry, type SqlTab } from "../../lib/dbStore";
import { ask } from "../../lib/dbConfirm";
import { useTxEpoch } from "../../lib/dbTxEpoch";
import { txStateText } from "../../lib/txResultState";
import { clearEditsForTab, pendingResultEdits, pendingForTab, useEditRevision } from "../../lib/dbDirtyEdits";
import { resultPairOf } from "../../lib/dbResultLayout";
import { guessTable } from "../../lib/resultExport";
import { statementTitle } from "../../lib/sqlStatementTitle";
import type { SqlQuickFix } from "../../lib/sqlQuickFix";
import { ViewActivityContext } from "../../lib/viewActivity";
export type ResultFixActions = { find: (entry: ResultEntry) => Promise<SqlQuickFix[]>; apply: (entry: ResultEntry, fix: SqlQuickFix) => void };

/** SQL 控制台下半：每条语句一个结果标签 + 执行计划 + 输出。 */
export const ResultPanel = memo(function ResultPanel({ tab: seed, height, active = true, onLocate, onFillSql, fixes, onReviewOriginal, expanded, onToggleExpanded }: { tab: SqlTab; height: number; active?: boolean; onLocate?:(line:number)=>void; onFillSql?:(sql:string)=>void; fixes?: ResultFixActions; onReviewOriginal?:(sql:string)=>void; expanded?: boolean; onToggleExpanded?: () => void }) {
  const tab = useDbSelector(state => {
    const live = state.tabs.find(candidate => candidate.id === seed.id);
    return live?.kind === "sql" ? live : seed;
  });
  const { id, connId, slot, run, maxRows, timeoutSec, review, tx } = tab;
  const rowTab = useMemo(() => ({ id, connId, slot, run, maxRows, timeoutSec, review, tx }), [id, connId, slot, run, maxRows, timeoutSec, review, tx]);
  /** 看过的结果视图保活：切标签回来时本地筛选、排序、滚动与单元格选择都还在。 */
  const [kept, setKept] = useState<string[]>([]);
  const [toolbarHost, setToolbarHost] = useState<HTMLDivElement | null>(null);
  // A single replacement query has its status in the header. Keep the old result tabs fixed until it returns.
  const hasResults = tab.results.length > 0;
  const operation = useSqlQueryOperation(tab.id, tab.run?.id);
  const motion = useQueryMotion(operation, hasResults, active);
  /**
   * 脚本回执：语句数 > 10 时整段只占**一个**页签。
   *
   * 以前这里把 `batch.statements` 里所有未执行的语句都做成待执行页签（一条一个
   * `<button>`，无虚拟化），进度又每条更新一次 ⇒ 2000 条脚本仅渲染就要 76 秒。
   */
  const scriptBatch = isScriptRun(tab.batch) ? tab.batch : undefined;
  const scriptId = scriptBatch ? scriptViewId(scriptBatch.id) : null;
  const pending = useMemo(() => pendingTabs(tab.batch, hasResults), [hasResults, tab.batch]);
  const options = useMemo(() => [...tab.results, ...pending], [tab.results, pending]);
  const valid = !!scriptId && tab.view === scriptId || tab.view === "output" || tab.view === "plan" && tab.plan || options.some(r => r.id === tab.view);
  const view = valid ? tab.view! : scriptId ?? tab.results[0]?.id ?? pending[0]?.id ?? "output";
  const layout = options.length > 1 ? tab.resultLayout ?? "tabs" : "tabs";
  const pair = useMemo(() => resultPairOf(options.map(r => r.id), tab.resultPair, view), [options, tab.resultPair, view]);
  const visible = useMemo(() => view === scriptId ? (scriptId ? [scriptId] : []) : options.some(r => r.id === view) ? layout === "dual" ? pair : [view] : [], [options, view, layout, pair, scriptId]);
  const cur = tab.results.find((r) => r.id === view);
  const selectedResult = options.find(r => r.id === view);
  const merged = layout === "tabs" && cur?.kind === "rows" && (cur.sets?.length ?? 0) <= 1;
  const [outputVisited, setOutputVisited] = useState(view === "output");
  useEffect(() => { if (view === "output") setOutputVisited(true); }, [view]);
  const showOutput = view === "output" || view !== "plan" && view !== scriptId && !selectedResult;
  useEditRevision();
  useEffect(() => {
    const next = tab.results.filter(r => r.kind === "rows" && (visible.includes(r.id) || kept.includes(r.id))).map(r => r.id);
    if (next.length !== kept.length || next.some((id, i) => id !== kept[i])) setKept(next);
  }, [tab.results, visible, kept]);
  const rowViews = tab.results.filter(r => r.kind === "rows" && (visible.includes(r.id) || kept.includes(r.id)));
  /** 切结果标签不再卸载行视图，本地改动不会丢，所以这里不用再问。 */
  const setView = (v: string) => {
    if (v !== view) patchTab<SqlTab>(tab.id, { view: v, ...(layout === "dual" && options.some(r => r.id === v) && !pair.includes(v) ? { resultPair: resultPairOf(options.map(r => r.id), [v, pair[1]], v) as [string, string] } : {}) });
  };
  const pickPane = (position: number, id: string) => {
    const next = [...pair] as [string, string]; next[position] = id;
    patchTab<SqlTab>(tab.id, { resultPair: next, view: id });
  };
  const rt = rtOf(tab.connId);
  const tables = useMemo(() => (rt.tables ?? []).map(t => t.name), [rt.tables]);
  const prefix = `dbx-results-${tab.id}`;
  /** 回执模式下只给前几个查询结果留页签，其余从回执里点开（页签数不随语句数增长）。 */
  const stripResults = scriptId ? scriptTabResults(tab.results) : tab.results;
  const items = [
    ...(scriptId && scriptBatch ? [{
      id: scriptId,
      title: `脚本 · ${scriptBatch.statements.length} 条语句`,
      label: <>
        <Icon name={scriptBatch.status === "running" ? "activity" : scriptBatch.status === "done" ? "check" : scriptBatch.status === "failed" ? "alert" : "stop"} size={16} />
        <span className="dbx-result-tab-name">脚本</span>
        <span className="dbx-cnt">{thousands(scriptBatch.completed)} / {thousands(scriptBatch.statements.length)}</span>
        {(scriptBatch.script?.failed ?? 0) > 0 && <span className="bad">{thousands(scriptBatch.script!.failed)} 失败</span>}
      </>,
    }] : []),
    ...stripResults.map(r => {
      const dirty = r.kind === "rows" ? pendingResultEdits(tab.id, r.id) : 0;
      const table = r.kind === "rows" ? guessTable(r.sql) : null;
      // 紧贴语句的那行注释就是它的名字（`-- 物料主档`）；没有注释才退回序号。
      const name = statementTitle(r.sql);
      const kindLabel = r.kind === "rows" ? `查询 ${r.index}` : `语句 ${r.index}`;
      return { id: r.id, title: r.sql, label: <>
        {dirty > 0 && <span className="dbx-dirty-dot" role="img" aria-label={`有 ${dirty} 处未写回的改动`} title={`有 ${dirty} 处未写回的改动`} />}
        <Icon name={r.cancelled ? "stop" : r.kind === "error" ? "alert" : r.kind === "rows" ? "database" : "check"} size={16} />
        {r.pinned && <span className="dbx-cnt">已固定</span>}
        {name ? <><span className="dbx-result-tab-name">{name}</span><span className="dbx-cnt">{kindLabel}</span></> : kindLabel}
        {table && <span className="dbx-result-tab-table">· {table}</span>}
        {r.kind === "rows" && (r.sets?.length ?? 0) > 1 && <span className="dbx-cnt">{r.sets!.length} 个结果集</span>}
        {r.kind !== "rows" && <span className={r.kind === "error" && !r.cancelled ? "bad" : undefined}>{summaryOf(r)}</span>}
      </> };
    }),
    ...pending.map(r => {
      const name = statementTitle(r.sql);
      return { id: r.id, title: r.sql, label: <><Icon name={r.state === "running" ? "activity" : r.state === "skipped" ? "stop" : "clock"} size={16} />{name ? <><span className="dbx-result-tab-name">{name}</span><span className="dbx-cnt">{`查询 ${r.index}`}</span></> : `查询 ${r.index}`}<span className="dbx-cnt">{r.state === "running" ? "执行中" : r.state === "skipped" ? "未执行" : "等待"}</span></> };
    }),
    ...(tab.plan ? [{ id: "plan", label: <><Icon name="activity" size={16} />执行计划</> }] : []),
    { id: "output", label: <><Icon name="terminal" size={16} />输出{tab.output.length > 0 && <span className="dbx-cnt">{tab.output.length}</span>}</> },
  ];
  const release = async () => {
    const count = pendingForTab(tab.id);
    if (count > 0) {
      const ok = await ask(
        "有未写回的改动",
        `还有 ${count} 处改动没有写回数据库。释放结果会把这些改动一起丢掉，确定吗？`,
        "丢弃并释放",
        true,
      );
      if (!ok) return;
    }
    clearEditsForTab(tab.id);
    patchTab<SqlTab>(tab.id, { results: [], plan: null, view: "output", batch: undefined, resultPair: undefined });
  };
  const paneHeading = (result: typeof options[number]) => layout === "dual" &&
    <ResultPaneHeading result={result} options={options.filter(o => o.id === result.id || !pair.includes(o.id))} onPick={id => pickPane(pair.indexOf(result.id), id)} onLocate={onLocate} />;
  const viewItems: ContextMenuItem[] = [
    ...(cur?.kind === "rows" ? [{ label: cur.pinned ? "取消固定结果" : "固定结果", icon: "pin" as const, checked: !!cur.pinned,
      disabled: isRunning(tab) || cur.loadingMore || pendingResultEdits(tab.id, cur.id) > 0,
      hint: pendingResultEdits(tab.id, cur.id) ? "请先写回或撤销改动" : undefined,
      onSelect: () => patchTab<SqlTab>(tab.id, { results: tab.results.map(result => result.id === cur.id ? { ...result, pinned: !result.pinned } : result) }) }] : []),
    ...(layout === "tabs" && selectedResult && onLocate ? [{ label: `定位 SQL 第 ${selectedResult.startLine ?? 1} 行`, icon: "locateSql" as const, onSelect: () => onLocate(selectedResult.startLine ?? 1) }] : []),
    ...(options.length > 1 && !scriptId ? (["tabs", "dual"] as const).map(mode => ({ label: mode === "tabs" ? "标签" : "双栏", icon: mode === "tabs" ? "panel" as const : "columns" as const,
      checked: layout === mode, onSelect: () => patchTab<SqlTab>(tab.id, { resultLayout: mode, resultPair: pair as [string, string] }) })) : []),
    ...(onToggleExpanded ? [{ label: expanded ? "恢复 SQL 与结果分屏" : "放大结果区", icon: expanded ? "collapse" as const : "expand" as const, onSelect: onToggleExpanded }] : []),
    ...(tab.results.length ? [{ label: "释放查询结果", icon: "close" as const, separator: true, disabled: isRunning(tab), onSelect: () => void release() }] : []),
  ];

  return (
    <section className="dbx-res" hidden={!active} aria-labelledby={`${prefix}-region`} style={{ height }}>
      <div className="dbx-result-head" data-merged={merged || undefined}>
        <span id={`${prefix}-region`} className="dbx-region-label">结果区</span>
        <ResultTabList prefix={prefix} label="查询结果" items={items} value={view} onSelect={setView} />
        <ResultBaselineSummary /><DbQueryStatus operation={operation} settling={motion.settling} previousAt={cur ? cur.completedAt ?? 0 : undefined} sql={tab.batch ? tab.batch.statements.find(s => s.index === (tab.batch?.activeIndex ?? (tab.batch?.statements.length === 1 ? 1 : undefined)))?.sql : cur?.sql} />
        <DbQueryTrack operation={operation} settling={motion.settling} enabled={hasResults || !!scriptBatch} />
        {cur?.parentResultId && options.some(result => result.id === cur.parentResultId) &&
          <button type="button" className="dbx-lk" onClick={() => setView(cur.parentResultId!)}>返回来源结果</button>}
        {scriptId && view !== scriptId && <button type="button" className="dbx-lk" onClick={() => setView(scriptId)}>返回脚本回执</button>}
        {merged && <div ref={setToolbarHost} className="dbx-result-toolbar-host" />}
        <ResultViewActions items={viewItems} />
      </div>
      <div className="dbx-result-view" id={`${prefix}-panel`} role="tabpanel" tabIndex={0} aria-labelledby={resultTabId(prefix, view)}>
      <ViewActivityContext.Provider value={active}>
      <div className="dbx-result-panes" data-layout={layout} data-dbq-reveal={motion.reveal || undefined}>
      {scriptId && scriptBatch && <section className="dbx-result-keep" hidden={view !== scriptId} aria-label="脚本回执">
        <ScriptRunView tab={tab} batch={scriptBatch} onLocate={onLocate} onOpenResult={setView} />
      </section>}
      {rowViews.map(r => <section key={r.id} className="dbx-result-keep" hidden={!visible.includes(r.id)} style={{ order: visible.indexOf(r.id) }} aria-label={`查询 ${r.index} 结果`}>
        {paneHeading(r)}
        <ViewActivityContext.Provider value={active && visible.includes(r.id)}>
        <RowsEntryView toolbarTarget={merged && r.id === view ? toolbarHost : null} tab={rowTab} entry={r} isLast={ownsCursor(tab.connId, tab.slot, r.id)} onLocate={onLocate} onFillSql={onFillSql} onReviewOriginal={onReviewOriginal} />
        </ViewActivityContext.Provider>
      </section>)}
      {pending.filter(r => visible.includes(r.id)).map(r => <section key={r.id} className="dbx-result-keep" style={{ order: visible.indexOf(r.id) }} aria-label={`查询 ${r.index} 结果`}>
        {paneHeading(r)}
        <DbQueryWaiting operation={operation} source={operation?.scope} state={r.state === "running" ? "running" : r.state === "skipped" ? "skipped" : "queued"} index={r.index} sql={r.sql} batch={tab.batch} />
      </section>)}
      {tab.results.filter(r => r.kind !== "rows" && visible.includes(r.id)).map(r => <section key={r.id} className="dbx-result-keep" style={{ order: visible.indexOf(r.id) }} aria-label={`语句 ${r.index} 结果`}>
        {paneHeading(r)}
        <EntryView tab={tab} entry={r} tables={tables} onLocate={onLocate} fixes={fixes} />
      </section>)}
      {view === "plan" && tab.plan && <PlanView plan={tab.plan} connId={tab.connId} />}
      {(showOutput || outputVisited) && <OutputView key={tab.id} tab={tab} active={active && showOutput} />}
      </div>
      </ViewActivityContext.Provider>
      </div>
    </section>
  );
});

/**
 * 非表格结果（写语句 / 空结果）。提交状态交给 `txStateText`：按会话的提交纪元说
 * 「这条语句现在到底提交了没有」，提交之后不再继续挂着「尚未提交」。
 */
function EntryView({ tab, entry, tables, onLocate, fixes }: { tab: SqlTab; entry: ResultEntry; tables: string[]; onLocate?:(line:number)=>void; fixes?: ResultFixActions }) {
  const epoch = useTxEpoch(tab.connId, tab.slot);
  // 取消执行也要把错误码、相似表建议和「重新连接」入口留在页面上；
  // 只在摘要上标注「已停止」，不能整个吞掉 DbErrorBox（P1-3）。
  if (entry.kind === "error") return <div style={{ overflow: "auto" }}><DbErrorBox error={entry.error ?? ""} errorCode={entry.errorCode} sql={entry.sql} knownTables={tables} connId={tab.connId} tabId={tab.id} slot={tab.slot} cancelled={entry.cancelled} contextSchema={entry.context?.schema}
    onFixes={fixes && entry.context?.target?.editorSql !== undefined ? () => fixes.find(entry) : undefined}
    onApply={fixes ? fix => fixes.apply(entry, fix) : undefined}
    // 传进来的是**语句内**行号；编辑器要的是整个脚本的行号，按语句首行换算。
    onLocate={(line) => { const base = entry.startLine ?? 1; onLocate?.(line == null ? base : base - 1 + line); }}
    index={tab.results.length > 1 ? entry.index : undefined} /></div>;
  if (entry.kind === "update")
    return (
      <div className="dbx-update">
        <span className="big">{entry.updateCount >= 0 ? `影响 ${thousands(entry.updateCount)} 行` : "执行完成"}</span>
        <span className="dbx-muted">
          {entry.ms} ms ·{" "}
          {txStateText(entry, epoch)}
        </span>
        <StatsLine stats={entry.stats} />
      </div>
    );
  // rows 走 `RowsEntryView`（它要把结果标签接进同一条结果条）；这里只剩非表格视图
  return null;
}

/** Autotrace 统计行（A2）。`stats` 为 null 时**整行不渲染**——读不到统计不等于 0。 */
function StatsLine({ stats }: { stats: ResultEntry["stats"] }) {
  const text = statsText(stats);
  if (!text) return null;
  return (
    <span className="dbx-stats" title={statsTitle(stats) ?? undefined}>
      <Icon name="activity" size={16} />
      实际执行统计 · {text}
    </span>
  );
}

function OutputView({ tab, active }: { tab: SqlTab; active: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const seenOutput = useRef(tab.output);
  const [unseen, setUnseen] = useState(0);
  const bottom = () => {
    const el = ref.current;
    if (el) { el.scrollTop = el.scrollHeight; el.focus({ preventScroll: true }); }
    following.current = true;
    setUnseen(0);
  };
  useLayoutEffect(() => {
    if (!active) return;
    const previous = seenOutput.current;
    seenOutput.current = tab.output;
    if (following.current) { const el = ref.current; if (el) el.scrollTop = el.scrollHeight; }
    else if (previous !== tab.output) {
      const last = previous[previous.length - 1], index = last ? tab.output.lastIndexOf(last) : -1;
      if (!tab.output.length) setUnseen(0);
      else setUnseen(count => count + tab.output.length - index - 1);
    }
  }, [tab.output, active]);
  return (
    <div className="dbx-output-view" hidden={!active}>
    <div ref={ref} className="dbx-output" tabIndex={0} aria-label="查询输出" onScroll={event => {
      const el = event.currentTarget;
      following.current = el.scrollHeight - el.clientHeight - el.scrollTop < 24;
      if (following.current) setUnseen(0);
    }}>
      {tab.output.length === 0 && <span className="info">{tab.results.length || tab.plan || tab.run
        ? "暂无执行输出。" : "执行 SQL 后，查询结果和执行信息会显示在这里。"}</span>}
      {tab.output.map((l, i) => (
        <div key={i} className={l.tone}>
          {l.text}
        </div>
      ))}
    </div>
    {unseen > 0 && <div className="dbx-rfoot"><span role="status">{unseen} 条新输出</span><button type="button" className="dbx-lk" onClick={bottom}>跳到底部</button></div>}
    </div>
  );
}
