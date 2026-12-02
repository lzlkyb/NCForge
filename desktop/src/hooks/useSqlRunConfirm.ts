/**
 * SQL 控制台「执行前确认」的两个弹框状态：危险语句确认、绑定参数输入。
 *
 * 从 SqlConsole 拆出（2026-11-13）：两者同一个生命周期——切标签 / 换连接就必须一起丢掉，
 * 否则点头确认后语句会跑到新连接上（「拿 A 库的 DELETE 删 B 库」）。
 */
import { useCallback, useEffect, useRef, useState, type MutableRefObject, type RefObject } from "react";
import type { DangerItem } from "../components/db/SqlDangerDialog";
import type { RunStmt, SqlRunMode } from "../lib/sqlEditorTarget";
import type { SqlEditorApi, SqlExecutionScope } from "../components/db/SqlEditor";
import { toast } from "../components/ui/toast";
import { runStatements } from "../lib/dbActions";
import { dangerousStatements } from "../lib/sqlDanger";
import { dbSourceOf } from "../lib/dbApi";
import { connectionKey } from "../lib/dbResultContext";
import { bindQuery, canParameterizeQuery, canReviewQuery, queryParameters } from "../lib/sqlQueryParameters";
import { connOf, rtOf, sqlTabOf, type SqlTab } from "../lib/dbStore";
import { ask, ensureConnected } from "../lib/dbConfirm";
import { SCRIPT_TAB_LIMIT, preflightScope } from "../lib/scriptRun";
import { loadScriptPolicy } from "../lib/scriptRunOptions";
import { reviewFingerprint, reviewSqlMatches, reviewTargetMatches, type QueryReviewTarget } from "../lib/dbQueryReview";
import type { BoundCell } from "../lib/dbApi";
import { querySnippet, type QueryParameterType, type Snippet } from "../lib/dbSnippets";

/** 用户确认后要跑的那一次（语句已从编辑器取出，不能等确认时再取一遍）。 */
export interface PendingRun { tabId: string; mode: SqlRunMode; stmts: RunStmt[]; collectStats: boolean }
export interface ParameterRequest { names: string[]; target: string; snippet?: Snippet; initialTypes?: Record<string, QueryParameterType>; submit: (values: Map<string, BoundCell>) => void }

function useSqlRunConfirm(tabId: string, connId: string | null | undefined) {
  /** 待确认的危险语句；非空即弹框。 */
  const [danger, setDanger] = useState<{ items: DangerItem[]; total: number } | null>(null);
  const [parameters, setParameters] = useState<ParameterRequest | null>(null);
  const pending = useRef<PendingRun | null>(null);
  // 切标签就丢掉待确认的弹框：这些语句属于上一个标签的连接。
  useEffect(() => { setDanger(null); pending.current = null; setParameters(null); }, [tabId, connId]);
  /** 拦下一次执行，弹危险语句确认框。 */
  const askDanger = useCallback((run: PendingRun, items: DangerItem[], total: number) => {
    pending.current = run;
    setDanger({ items, total });
  }, []);
  /** 用户点了「仍要执行」：取出被拦下的那一次并关框。 */
  const takeDanger = (): PendingRun | null => {
    const p = pending.current;
    pending.current = null;
    setDanger(null);
    return p;
  };
  const cancelDanger = () => { pending.current = null; setDanger(null); };
  return { danger, askDanger, takeDanger, cancelDanger, parameters, setParameters };
}

export function useSqlConsoleRun(tab: SqlTab, api: RefObject<SqlEditorApi | null>, scope: SqlExecutionScope | null, activeRef: MutableRefObject<boolean>, activeTabId: RefObject<string>) {
  const tabId = tab.id;
  const scopeRef = useRef(scope); scopeRef.current = scope;
  const executingScopes = useRef(new Map<string, SqlExecutionScope>());
  const { danger, askDanger, takeDanger, cancelDanger, parameters, setParameters } = useSqlRunConfirm(tabId, tab.connId);
  const execute = useCallback(
    async (mode: SqlRunMode, stmts: RunStmt[], collectStats: boolean, bound?: { bindings?: ReturnType<typeof bindQuery>[]; targetCurrent?: () => boolean; dangerConfirmed?: boolean }) => {
      /**
       * 「停止并回滚到脚本开始」+ 脚本里含 DDL：Oracle 执行 DDL 前会隐式提交，
       * 那条回滚撤不回来。跑之前把「能撤多少、撤不了多少」说清楚，不糊弄。
       */
      if (stmts.length > SCRIPT_TAB_LIMIT) {
        const connId = sqlTabOf(tabId)?.connId;
        if (loadScriptPolicy(connId, connOf(connId)?.env).onError === "rollback") {
          const scope = preflightScope(stmts.map(s => s.text));
          if (scope.ddl > 0) {
            const ok = await ask(
              "回滚到脚本开始？",
              `这次脚本里有 ${scope.ddl} 条 DDL。Oracle 在执行 DDL 前会先提交事务，所以万一半路出错，`
                + `「回滚到脚本开始」只能撤掉那 ${scope.dml} 条 DML——${scope.ddl} 条 DDL 已经生效、撤不回来。\n\n`
                + "要继续吗？（也可以先在「脚本执行设置」里把出错策略改成「停止」，由你自己决定怎么收尾）",
              "仍要执行",
              true,
            );
            if (!ok) { toast("已取消执行，语句没有执行", "info"); return; }
          }
        }
      }
      const executionScope = { tabId, selected: mode === "auto" && scopeRef.current?.tabId === tabId && scopeRef.current.selected, statements: stmts };
      api.current?.markRun?.(stmts);
      executingScopes.current.set(tabId, executionScope);
      try {
        const outcome = await runStatements(tabId, stmts, { collectStats, ...bound });
        if (outcome.failLine && activeRef.current && activeTabId.current === tabId && api.current?.canRevealExecutionError?.(stmts[0])) {
          if (outcome.failColumn !== undefined) api.current.reveal(outcome.failLine, outcome.failColumn);
          else api.current.reveal(outcome.failLine);
        }
      } finally {
        if (executingScopes.current.get(tabId) === executionScope) executingScopes.current.delete(tabId);
      }
    },
    [tabId, api, activeRef, activeTabId],
  );

  /**
   * 执行入口。危险语句在这里先拦一次：没有 WHERE 的 UPDATE / DELETE 弹框确认，
   * DROP / TRUNCATE 只给一条 warning——删表的人通常是有意的，每次都拦会变成点确认训练。
   */
  const run = useCallback(
    async (mode: SqlRunMode, collectStats = false, historyTarget?: QueryReviewTarget) => {
      const stmts = api.current?.target(mode) ?? [];
      if (stmts.length === 0) {
        toast(mode === "current" ? "光标处没有语句" : "执行范围内没有可执行的语句", "info");
        return;
      }
      if (tab.review && tab.connId) {
        if (stmts.length !== 1 || !canReviewQuery(stmts[0].text)) return toast("复查草稿只执行单条查询。", "warning");
        if (rtOf(tab.connId).status !== "connected" && !(await ensureConnected(tab.connId))) return;
        if (!activeRef.current || activeTabId.current !== tabId || sqlTabOf(tabId)?.review?.target !== tab.review.target) return;
        const live = rtOf(tab.connId);
        if (!reviewTargetMatches(tab.review.target, connOf(tab.connId), live.currentSchema ?? live.info?.schema)) {
          return toast("复查目标已变化，请重新确认连接与 schema。", "warning");
        }
      }
      const historyCurrent = historyTarget ? () => {
        const live = rtOf(historyTarget.connId);
        return activeRef.current && activeTabId.current === tabId && sqlTabOf(tabId)?.connId === historyTarget.connId &&
          reviewTargetMatches(historyTarget, connOf(historyTarget.connId), live.currentSchema ?? live.info?.schema);
      } : undefined;
      if (historyCurrent && !historyCurrent()) return toast("执行目标已变化，请重新发起查询。", "warning");
      const names = [...new Set(stmts.flatMap(s => {
        const names = queryParameters(s.text);
        return names.length && canParameterizeQuery(s.text) ? names : [];
      }))];
      if (tab.connId && names.length) {
        if (stmts.length !== 1) return toast("请单独执行带参数的查询。", "info");
        const connId = tab.connId;
        const conn = connOf(connId), identity = connectionKey(conn);
        const currentSchema = () => rtOf(connId).currentSchema ?? rtOf(connId).info?.schema;
        const schema = currentSchema();
        const review = tab.review;
        const targetCurrent = () => activeRef.current && activeTabId.current === tabId &&
          sqlTabOf(tabId)?.connId === connId && connectionKey(connOf(connId)) === identity &&
          (schema === undefined || currentSchema() === schema) &&
          (!review || reviewTargetMatches(review.target, connOf(connId), currentSchema())) && (historyCurrent?.() ?? true);
        setParameters({
          names, target: [dbSourceOf(conn), schema ?? conn?.user].filter(Boolean).join(" · "),
          snippet: querySnippet(connId, schema, stmts[0].text, conn ? reviewFingerprint(identity, conn.env) : undefined),
          initialTypes: review && reviewSqlMatches(review.sql, stmts[0].text) ? review.parameterTypes : undefined,
          submit: values => {
            setParameters(null);
            if (!targetCurrent()) return toast("执行目标已变化，请重新发起查询。", "warning");
            void execute(mode, stmts, false, { bindings: [bindQuery(stmts[0].text, values)], targetCurrent });
          },
        });
        return;
      }
      const found = dangerousStatements(stmts.map((s) => s.text));
      if (!historyCurrent) for (const item of found) if (item.finding.advisory) toast(`这条语句不可撤销：${item.finding.verb} ${item.finding.table}`, "warning");
      const blocked = found.filter((item) => !item.finding.advisory);
      if (blocked.length > 0 && tab.connId && !historyCurrent) {
        // 语句在这一刻已经取出来了：等用户在框里按「仍要执行」时编辑器可能已经改过，
        // 那就不是他确认过的那一条了。
        askDanger({ tabId, mode, stmts, collectStats }, blocked, stmts.length);
        return;
      }
      // `dangerConfirmed`：危险语句已经在这里问过（advisory 也 toast 过），
      // 不再让 `runStatements` 里的闸门问第二遍。
      await execute(mode, stmts, collectStats, { dangerConfirmed: !historyCurrent, ...(historyCurrent ? { targetCurrent: historyCurrent } : {}) });
    },
    [execute, tab.connId, tab.review, tabId, askDanger, setParameters, api, activeRef, activeTabId],
  );

  const confirmDanger = () => {
    const p = takeDanger();
    // 双保险：切标签的 effect 已经清过，这里再核一次标签身份
    if (p && p.tabId !== tabId) { toast("标签已切换，这次执行已取消", "info"); return; }
    if (p) void execute(p.mode, p.stmts, p.collectStats, { dangerConfirmed: true });
  };
  return { run, danger, confirmDanger, cancelDanger, parameters, setParameters, executingScopes };
}
