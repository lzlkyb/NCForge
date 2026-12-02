import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "../ui/toast";
import { SqlToolbar } from "./SqlToolbar";
import { SqlEditor, type SqlEditorApi, type SqlExecutionScope, type RunStmt } from "./SqlEditor";
import { ResultPanel, type ResultFixActions } from "./ResultPanel";
import { HistoryDrawer } from "./HistoryDrawer";
import { SnippetDrawer } from "./SnippetDrawer";
import { SqlCompletionMemoryDrawer } from "./SqlCompletionMemoryDrawer";
import { SessionDrawer } from "./SessionDrawer";
import { InsertExportDialog } from "./InsertExportDialog";
import { ValueSearchDialog } from "./ValueSearchDialog";
import { ScriptReplayDialog } from "./ScriptReplayDialog";
import { ScriptSettingsDialog } from "./ScriptRunSettings";
import { SqlDangerDialog } from "./SqlDangerDialog";
import { SqlOutlineBar } from "./SqlOutlineBar";
import { explain, newConsole } from "../../lib/dbActions";
import { cancelOperation, getOperations } from "../../lib/operations";
import { dbApi } from "../../lib/dbApi";
import { sqlQuickFixes } from "../../lib/sqlQuickFix";
import { SqlParameterDialog } from "./SqlParameterDialog";
import { QueryReviewDialog } from "./QueryReviewDialog";
import { friendlyDbError } from "../../lib/db";
import { guessTable } from "../../lib/resultExport";
import { changeSchema, closeSessionPanel, columnsOf, isRunning, openSessionPanel, sqlTabOf, useDbSelector, type SqlTab } from "../../lib/dbStore";
import { repairResultContext } from "../../lib/dbQuickFixContext";
import { useSqlConsoleSplit, type SqlConsoleFocus } from "../../hooks/useSqlConsoleSplit";
import { useSqlConsoleRun } from "../../hooks/useSqlRunConfirm";
import { useViewActive } from "../../lib/viewActivity";
import { updateSnippet } from "../../lib/dbSnippets";
import { reviewSqlMatches, reviewTargetLabel, reviewTargetMatches } from "../../lib/dbQueryReview";
import { Icon } from "../ui/icon";
import "../../db-execution.css";
/** SQL 控制台：工具条 / 事务条 / 编辑器 / 可拖高度的结果区 / 历史与会话抽屉。 */

export function SqlConsole({ tab }: { tab: SqlTab }) {
  const active = useViewActive();
  const activeRef = useRef(active); activeRef.current = active;
  const api = useRef<SqlEditorApi | null>(null);
  const split = useSqlConsoleSplit(tab.id);
  const [scope,setScope]=useState<SqlExecutionScope | null>(null);
  const [outline, setOutline] = useState<{ tabId: string; statements: RunStmt[] } | null>(null);
  const revealOutline = useCallback((line: number) => api.current?.reveal(line), []);
  const activeTabId = useRef(tab.id); activeTabId.current = tab.id;
  /** 右侧抽屉：历史与片段互斥（同一列位置，同时开就挤成两栏了）。 */
  const [side, setSide] = useState<"history" | "snips" | "memory" | null>(null);
  // 会话面板是页级状态（按钮在工具条、抽屉在 body 里），放 store 才不用层层回调
  const sessOpen = useDbSelector((s) => s.sessionPanel?.connId === tab.connId && tab.connId != null);
  /** 导出对话框：光标处那条语句 + 猜出来的表名。 */
  const [exp, setExp] = useState<{ sql: string; table: string } | null>(null);
  /** 全库按值反查（连接级工具，从工具条开）。 */
  const [vsOpen, setVsOpen] = useState(false);
  /** 回放 .sql 文件（按名字取文件，不进编辑器）与脚本执行设置：互斥，合一个状态省一个 hook。 */
  const [toolDialog, setToolDialog] = useState<"replay" | "scriptSettings" | null>(null);
  const [changeReviewTarget, setChangeReviewTarget] = useState(false);
  const reviewMismatch = useDbSelector(state => {
    if (!tab.review || !tab.connId) return !!tab.review;
    const runtime = state.rt[tab.connId];
    return !reviewTargetMatches(tab.review.target, state.conns.find(conn => conn.id === tab.connId) ?? null, runtime?.currentSchema ?? runtime?.info?.schema);
  });
  const tabId = tab.id;
  const visitedResults = useRef(new Set<string>());
  const retainedResults = useDbSelector(state =>
    state.tabs.filter((candidate): candidate is SqlTab => candidate.kind === "sql" && (candidate.id === tabId || visitedResults.current.has(candidate.id))),
  (a, b) => a.length === b.length && a.every((candidate, i) => candidate.id === b[i].id));
  const { run, danger, confirmDanger, cancelDanger, parameters, setParameters, executingScopes } = useSqlConsoleRun(tab, api, scope, activeRef, activeTabId);
  useEffect(() => {
    if (!active) return;
    visitedResults.current.add(tabId);
    const insert = (event: Event) => {
      const detail = (event as CustomEvent<{ tabId: string; text: string }>).detail;
      if (detail.tabId === tabId) api.current?.insert(detail.text);
    };
    window.addEventListener("ncforge-db-insert-name", insert);
    return () => window.removeEventListener("ncforge-db-insert-name", insert);
  }, [active, tabId]);

  const onExplain = () => {
    if (reviewMismatch) return toast("请先核对复查执行目标。", "warning");
    const s = api.current?.target("current")[0];
    if (s) void explain(tabId, s.text);
  };

  /** 导出用的是「光标处这条语句」，不是编辑区全部——和「执行」的取值口径保持一致。 */
  const onExport = () => {
    if (reviewMismatch) return toast("请先核对复查执行目标。", "warning");
    const s = api.current?.target("current")[0];
    if (!s) return toast("光标处没有语句", "info");
    setExp({ sql: s.text, table: guessTable(s.text) });
  };

  /**
   * 停止：只发取消，不改 running——被取消的语句会带着 ORA-01013 从原来那个请求返回，
   * 由 runStatements 正常收尾把 running 置回 false。这里抢先置 false 会让结果区
   * 在真正的响应到达前先闪一下「没有错误」。
   *
   * 必须带上标签的会话槽（A0）：不带就取消了 primary，而真正在跑的是槽里那条。
   */
  const onStop = useCallback(() => {
    if (!tab.connId) return;
    // 执行计划也是一个可取消任务，且现在跑在标签自己的会话上；先找任务，
    // 再退回到直接取消槽，避免「停止」把另一条空闲能会话取消掉。
    const task=getOperations().find(o=>(o.key===`db.sql:${tab.id}` || o.key===`db.explain:${tab.id}`) && o.endedAt===undefined);
    if(task) void cancelOperation(task.id);
    else void dbApi.cancel(tab.connId, tab.slot).catch((e) => toast(`取消失败：${friendlyDbError(e)}`, "error"));
  }, [tab.id,tab.connId, tab.slot]);

  const focus = (mode: SqlConsoleFocus) => {
    split.setFocus(mode);
    requestAnimationFrame(() => {
      if (!activeRef.current || activeTabId.current !== tab.id) return;
      if (mode === "results") {
        const grids = split.bodyRef.current?.querySelectorAll<HTMLElement>('[role="grid"]');
        Array.from(grids ?? []).find(grid => !grid.closest("[hidden]"))?.focus({ preventScroll: true });
      }
      else api.current?.focus();
    });
  };
  const setSplitFocus = split.setFocus;
  const locateResult = useCallback((line: number) => {
    if (split.focus === "results") setSplitFocus("split");
    api.current?.reveal(line);
  }, [setSplitFocus, split.focus]);
  const fillResultSql = useCallback((sql: string) => {
    if (split.focus === "results") setSplitFocus("split");
    api.current?.setText(sql);
    toast("联查 SQL 已填入编辑器 · 确认后执行", "success");
  }, [setSplitFocus, split.focus]);
  const openReviewOriginal = useCallback((sql: string) => void newConsole(tab.connId, sql), [tab.connId]);
  const resultFixes = useMemo<ResultFixActions>(() => ({
    find: async entry => {
      const current = repairResultContext(entry, tabId);
      return current ? sqlQuickFixes(entry.error ?? "", entry.sql, current.tables,
        async table => (await columnsOf(current.connId, table)).map(column => column.name),
        async name => dbApi.locate(current.connId, name)) : [];
    },
    apply: (entry, fix) => {
      const current = repairResultContext(entry, tabId);
      const stale = () => toast("SQL 或连接已变化，请重新执行后再修复。", "warning");
      if (!current) { stale(); return; }
      if (fix.schema !== undefined) {
        void changeSchema(current.connId, fix.schema).then(s => toast(`默认 schema 已切到 ${s || "登录账号"} · 请重新执行`, "success"), e => toast(friendlyDbError(e), "error"));
        return;
      }
      if (split.focus === "results") setSplitFocus("split");
      if (!api.current?.fix?.({ editorSql: current.editorSql, start: current.offset + fix.start, end: current.offset + fix.end, text: fix.text })) stale();
    },
  }), [setSplitFocus, split.focus, tabId]);
  return (
    <div className="dbx-console">
      <SqlToolbar
        key={tabId}
        tab={tab}
        scope={isRunning(tab) ? executingScopes.current.get(tab.id) ?? null : scope}
        scriptCount={outline?.tabId === tab.id ? outline.statements.length : undefined}
        focusMode={split.focus}
        onFocusChange={focus}
        onRun={(m, collectStats) => void run(m, collectStats)}
        onStop={onStop}
        onExplain={onExplain}
        onFormat={(scope) => api.current?.format(scope)}
        onExport={onExport}
        onValueSearch={() => setVsOpen(true)}
        onScriptReplay={() => setToolDialog("replay")}
        onScriptSettings={() => setToolDialog("scriptSettings")}
        historyOpen={side === "history"}
        onHistory={() => setSide(side === "history" ? null : "history")}
        snipsOpen={side === "snips"}
        onSnips={() => setSide(side === "snips" ? null : "snips")}
        memoryOpen={side === "memory"}
        onMemory={() => setSide(side === "memory" ? null : "memory")}
        sessionsOpen={sessOpen}
        onSessions={() => (sessOpen ? closeSessionPanel() : openSessionPanel(tab.connId))}
      />
      {tab.review && <div className={`dbx-review-target${reviewMismatch ? " mismatch" : ""}`} role="status">
        <Icon name="querySource" size={16} />
        <span>{reviewMismatch ? "请核对复查目标" : "复查目标"} · {reviewTargetLabel(tab.review.target)}</span>
        <button type="button" className="dbx-btn ghost" onClick={() => setChangeReviewTarget(true)}>更换复查目标</button>
      </div>}
      {changeReviewTarget && tab.review && <QueryReviewDialog review={{ ...tab.review.target, sql: tab.sql,
        parameterTypes: reviewSqlMatches(tab.sql, tab.review.sql) ? tab.review.parameterTypes : undefined,
        layout: reviewSqlMatches(tab.sql, tab.review.sql) ? tab.review.layout : undefined }} onClose={() => setChangeReviewTarget(false)} />}
      {/* 多语句脚本的导航：点了跳到该语句首行。条数少时组件自己返回 null。 */}
      {outline?.tabId === tab.id && <SqlOutlineBar statements={outline.statements} onPick={revealOutline} />}
      {danger && tab.connId && (
        <SqlDangerDialog items={danger.items} total={danger.total} connId={tab.connId} slot={tab.slot ?? null} onCancel={cancelDanger} onConfirm={confirmDanger} />
      )}
      {parameters && <SqlParameterDialog names={parameters.names} target={parameters.target} onClose={() => setParameters(null)} onRun={parameters.submit}
        initialTypes={parameters.initialTypes ?? parameters.snippet?.parameterTypes} onSaveTypes={parameters.snippet ? parameterTypes => updateSnippet(parameters.snippet!.id, { parameterTypes }) : undefined} />}
      {exp && tab.connId && (
        <InsertExportDialog tabId={tab.id}
          connId={tab.connId}
          table={exp.table}
          sql={exp.sql}
          onClose={() => setExp(null)}
        />
      )}
      {vsOpen && tab.connId && (
        <ValueSearchDialog tabId={tab.id} connId={tab.connId} onClose={() => setVsOpen(false)} />
      )}
      {toolDialog === "replay" && tab.connId && (
        <ScriptReplayDialog tab={tab} onClose={() => setToolDialog(null)} />
      )}
      {toolDialog === "scriptSettings" && (
        <ScriptSettingsDialog tab={tab} running={isRunning(tab)} onClose={() => setToolDialog(null)} />
      )}
      <div className="dbx-console-body">
        <div ref={split.bodyRef} className="dbx-console-main" data-focus={split.focus}>
          {/* 空页才出现的一行提示：新标签打开后最常问的三件事。不挡输入（pointer-events:none）。 */}
          {tab.sql.trim() === "" && tab.results.length === 0 && split.focus !== "results" && (
            <div className="dbx-sql-empty-hint" aria-hidden>
              写 SQL 后 Ctrl+Enter 执行 · 直接打表名就有提示 · 按 <kbd>?</kbd> 看全部快捷键
            </div>
          )}
          <SqlEditor tabId={tab.id} initial={tab.sql} onRun={(m) => void run(m)} apiRef={api} onScope={setScope} onOutline={setOutline} visible={active && split.focus !== "results"} />
          <div
            className="dbx-splitbar"
            ref={split.splitterRef}
            hidden={split.focus !== "split"}
            role="separator"
            aria-orientation="horizontal"
            aria-label="调整结果区高度"
            title="上下拖动调整结果区高度"
            data-dragging={split.dragging || undefined}
            tabIndex={0}
            aria-valuemin={split.min}
            aria-valuemax={split.max}
            aria-valuenow={split.height}
            onKeyDown={split.onKeyDown}
            onPointerDown={e => {
              if (!e.isPrimary || e.button !== 0) return;
              e.preventDefault();
              try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* Window listeners cover environments without capture. */ }
              split.startDrag(e.clientY, e.pointerId);
            }}
          />
          {/* Results own local filters, selections and scroll. Preserve their DOM
              across SQL tabs while reusing one Monaco editor. */}
          {(retainedResults.length ? retainedResults : [tab]).map(resultTab => {
            const current = resultTab.id === tabId;
            return <ResultPanel key={resultTab.id} tab={current ? tab : resultTab} height={current ? split.resultHeight : 0}
              active={active && current && split.focus !== "editor"} onReviewOriginal={current ? openReviewOriginal : undefined}
              expanded={current && split.focus === "results"}
              onToggleExpanded={current ? () => focus(split.focus === "results" ? "split" : "results") : undefined}
              fixes={current ? resultFixes : undefined} onLocate={current ? locateResult : undefined} onFillSql={current ? fillResultSql : undefined} />;
          })}
        </div>
        {side === "history" && tab.connId && (
          <HistoryDrawer
            connId={tab.connId}
            onClose={() => setSide(null)}
            onPick={(sql, runNow, target) => {
              api.current?.setText(sql);
              // 显式选择「填入并执行」后整段执行（可能是脚本）
              if (runNow && sqlTabOf(tabId)) void run("script", false, target);
            }}
          />
        )}
        {side === "snips" && tab.connId && (
          <SnippetDrawer
            connId={tab.connId}
            // 与执行当前语句、导出 INSERT 一样，优先使用选区或光标处的语句。
            getSql={() => (api.current?.target("current") ?? []).map((s) => s.text).join("\n\n")}
            onClose={() => setSide(null)}
            onPick={(sql) => api.current?.setText(sql)}
          />
        )}
        {side === "memory" && tab.connId && <SqlCompletionMemoryDrawer connId={tab.connId} onClose={() => setSide(null)} />}
        {sessOpen && tab.connId && <SessionDrawer connId={tab.connId} visible={active} onClose={closeSessionPanel} />}
      </div>
    </div>
  );
}
