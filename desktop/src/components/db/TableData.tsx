import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Icon } from "../ui/icon";
import { toast } from "../ui/toast";
import { ResultTable } from "./ResultTable";
import { TableDataChrome } from "./TableDataChrome";
import { friendlyDbError, qualifyTable, thousands, type DbError } from "../../lib/db";
import { dbApi, type BoundCell, type Cell, type ColumnInfo } from "../../lib/dbApi";
import { reconnectSession } from "../../lib/dbConfirm";
import { askDiscardEdits } from "../../lib/tableDiscard";
import { claimCursor, connOf, DEFAULT_TABLE_TIMEOUT, patchTab, rtOf, setTx, type TableTab } from "../../lib/dbStore";
import { useOperationActive } from "../../lib/operations";
import { finishTableReadFailure, useTableQueryFeedback } from "../../hooks/useTableQueryFeedback";
import { PAGE, pageSql, tableQuerySql, stripPage } from "../../lib/tableEdit";
import { seekPage, type PageAnchor, type TablePage as Page } from "../../lib/tablePaging";
import { captureResultContext, resultTargetIssue } from "../../lib/dbResultContext";
import { tableResultSources } from "../../lib/tableResultSources";
import { useCompareBaseline } from "../../lib/dbCompareState";
import { ResultBaselineSummary } from "./ResultCompare";
import { ResultContextNotice } from "./ResultContextNotice";
import { TableDataFooter } from "./TableDataFooter";

import { TableRelations } from "./TableRelations";
import { TxBar, useDbTransaction } from "./TxBar";
import { TableFilterBar } from "./TableFilterBar";
import { compileFilter, loadFilter } from "../../lib/dbConditions";
import { useRowDrafts } from "../../hooks/useRowDrafts";
import { useResultColumnKeys } from "../../hooks/useResultColumnKeys";
import { useTableEdits } from "../../hooks/useTableEdits";
import { useTablePlan } from "../../hooks/useTablePlan";
import { useSaveShortcut } from "../../hooks/useSaveShortcut";
import { useTableSave } from "../../hooks/useTableSave";
import { TableEditTools } from "./TableEditTools";
import { TableDataStatus } from "./TableDataStatus";
import { useDbReadOnly } from "../../lib/dbReadOnly";
import { useTableTabSync } from "../../hooks/useTableTabSync";
import { tableLobSource } from "../../lib/tableLob";
import { hasViewState, loadTableView, saveTableView } from "../../lib/dbTableView";
import { tableBlockedHint, tableCellEditable, tableFootHint } from "../../lib/tableEditGuard";
import { TableRestoreNotice } from "./TableRestoreNotice";
import { DbWritebackDialog } from "./DbWritebackDialog";
import { resultFilterQuery } from "../../lib/dbResultFollowup";
import { TableFollowupHost } from "./TableFollowupHost";
import { useViewActive } from "../../lib/viewActivity";

/**
 * 表页·数据：WHERE / ORDER BY + 分页（默认每页 500 行，按主键排）。
 * 双击单元格编辑，改过的格子标黄；「预览 SQL」看将要执行的 update；写回走当前连接的事务模式。
 * 没有主键的表或视图不给编辑入口——定位不到唯一行。
 */
export function TableData({ tab, cols, isView, zh, onImport, importBlocked, onExport, exportBlocked }: { tab: TableTab; cols: ColumnInfo[] | null; isView: boolean; zh: Record<string, string>; onImport?: () => void; importBlocked?: string; onExport?: () => void; exportBlocked?: string }) {
  const baseline = useCompareBaseline();
  const active = useViewActive();
  const pk = useMemo(() => (cols ?? []).filter((c) => c.pk).map((c) => c.name), [cols]);
  // 打开表页时的 schema 固化在标签上：之后切默认 schema，这一页的查询、写回、
  // 结构读取仍指向原来的表，不会悄悄改到另一个 schema 的同名表。
  const tableRef = useMemo(() => qualifyTable(tab.schema, tab.table), [tab.schema, tab.table]);
  const [q, setQ] = useState<ReturnType<typeof loadTableView>>(null);
  // 上次看到的页码 / 条件：切走再回来接着看；常用筛选改过（指纹不同）就让新条件生效。
  const filterKey = JSON.stringify(loadFilter(tab.connId, tab.table));
  const tableView = useRef<ReturnType<typeof loadTableView>>();
  if (tableView.current === undefined) tableView.current = tab.query ? { ...tab.query, page: 0 } : loadTableView(tab.connId, tableRef, filterKey);
  /**
   * 「恢复了上次的查看条件」这个状态本身要显式记住：不提示的话，用户看到的是一张
   * 只有几十行的表，而库里其实有几万行——这类「数据看起来丢了」的误会代价最高。
   */
  const [restored, setRestored] = useState(() => hasViewState(tableView.current ?? null));
  const [ui,setUi] = useState({loading:false,conflict:"",preview:false,saving:false,pendingInput:false,followup:null as ReturnType<typeof resultFilterQuery>,relationRow:null as Cell[]|null, conflictValues:[] as {name:string;before:Cell;current:Cell;after:Cell}[]});
  const {loading,conflict,preview,saving,followup}=ui;
  const setFollowup=(followup:ReturnType<typeof resultFilterQuery>)=>setUi(v=>({...v,followup}));
  const setLoading=(loading:boolean)=>setUi(v=>({...v,loading}));
  const setConflict=(conflict:string)=>setUi(v=>({...v,conflict}));
  const setPreview=(preview:boolean)=>setUi(v=>({...v,preview}));
  const setSaving=(saving:boolean)=>setUi(v=>({...v,saving}));
  const onPendingChange=useCallback((pendingInput:boolean)=>setUi(v=>v.pendingInput===pendingInput?v:{...v,pendingInput}),[]);
  const readonly = useDbReadOnly(tab.connId);
  const writing = useOperationActive("db.table.save:" + tab.id);
  const timeoutSec = tab.timeoutSec ?? DEFAULT_TABLE_TIMEOUT;
  const timeout = useRef(timeoutSec); timeout.current = timeoutSec; // 放进 ref：改上限不触发重查，否则会丢未写回的改动
  const transaction = useDbTransaction({connId:tab.connId, blocked:saving || loading || writing, readOnly:readonly});
  const txLocked = !!transaction.active || transaction.lost;
  useEffect(() => {
    if (!cols) return;
    try { setQ(tableView.current ?? {...tab.query ?? compileFilter(loadFilter(tab.connId,tab.table),cols),page:0}); }
    catch { setQ({where:"",order:"",params:[],page:0}); }
  },[cols,tab.connId,tab.table,tab.query]);
  const [data, setData] = useState<Page | null>(null);
  const { beginRead, setQuerySql, readError, setReadError, ...feedback } = useTableQueryFeedback(tab.id, tab.connId, tableRef, active, data?.at);
  const [connectionError, setConnectionError] = useState<DbError | null>(null);
  const [changed, setChanged] = useState<Map<string, Cell>>(new Map());

  // 新增行 / 待删除行都还在本地，写回时才落库。显示行 = 查询结果 + 新增草稿；放在这里是因为 `load` 的依赖数组要读到 `drafts.reset`。
  const page = data && "rows" in data ? data : null;
  const columnKeys = useResultColumnKeys({ context: page?.context, columns: page?.columns ?? [], table: tableRef, fields: cols, enabled: active });
  const sources = useMemo(() => page && tableResultSources(page, tab.id, tableRef, pk, timeoutSec), [page, tab.id, tableRef, pk, timeoutSec]);
  const drafts = useRowDrafts(page?.rows ?? null, page?.columns.length ?? 0);
  // 格子级动作（改一格 / 撤回一格 / 批量粘贴 / 复制整行）收在一处，见 hooks/useTableEdits。
  const edits = useTableEdits({ base: page?.rows.length ?? 0, rows: page?.rows ?? null, setChanged, drafts });
  // 取成独立引用：`load` 的依赖数组里只能放稳定值，放整个 `drafts` 会让每次渲染都重查。
  const resetDrafts = drafts.reset;

  const editable = !isView && pk.length > 0 && readonly === false && !saving && !loading && !connectionError && !txLocked;
  const order = q?.order || pk.map((p) => p.toLowerCase()).join(", ");
  /** 未写回的改动数：切子页 / 切文档 / 关标签前，外层据此拦一句。 */
  const dirtyCount = changed.size + drafts.pending + Number(ui.pendingInput);

  // 只接受最新查询的响应，避免页码与可编辑的行错位。
  const gen = useRef(0);
  const reading = useRef<typeof q>(null);
  const anchor = useRef<PageAnchor | null>(null);

  const load = useCallback(async () => {
    if (!q || reading.current===q) return;
    reading.current=q;
    const my = ++gen.current; setLoading(true);
    const task = beginRead(my, q.page + 1, () => my === gen.current && reading.current === q);
    try {
      claimCursor(tab.connId, null, task?.cursorOwner ?? tab.id); // 每次读取有独立归属，旧任务不能停止重开的表页
      const size = q.pageSize ?? PAGE;
      const key = JSON.stringify([tab.connId,tableRef,q.where,q.params,order,size]);
      const seek = !isView && !q.order && cols?.filter(c=>c.pk).every(c=>c.nullable===false) ? seekPage(tableRef.toLowerCase(),q.where,pk,key,q.page,anchor.current,size) : null;
      const sql = seek?.sql ?? pageSql(tableRef.toLowerCase(), q.where, order, q.page, size);
      setQuerySql(sql);
      const context = captureResultContext(tab.connId,connOf(tab.connId),tab.schema ?? rtOf(tab.connId).currentSchema ?? rtOf(tab.connId).info?.schema,sql);
      const r = await dbApi.execBound(tab.connId, sql, [...q.params,...(seek?.params ?? [])], size + 1, timeout.current);
      if (my !== gen.current) {task?.finish("cancelled","已被后续查询取代");return;}
      if (r.kind !== "rows") throw new Error("不是查询结果");
      setTx(tab.connId, r.tx);
      const result = stripPage(r.columns, r.rows, size);
      if (seek?.reverse) { result.rows.reverse(); result.hasNext = true; }
      anchor.current = {key,page:q.page,columns:result.columns,rows:result.rows};
      setData({ ...result, originalRows: result.rows, context, ms: r.ms, at:Date.now(), sql, pageNumber:q.page+1, exportSql:tableQuerySql(tableRef.toLowerCase(),q.where,order), params:q.params.map(p=>p && typeof p === "object" ? {...p} : p) });
      tableView.current = q;
      if (!tab.trail?.length) saveTableView(tab.connId, tableRef, { ...q, filterKey: JSON.stringify(loadFilter(tab.connId, tab.table)) }); // 追查键只在当前路径中生效
      setConnectionError(null);
      setChanged(new Map());resetDrafts();
      task?.finish("success",`已读取 ${result.rows.length} 行${result.hasNext ? "，可继续翻页" : ""}`);
    } catch (e) {
      const failure = finishTableReadFailure(task, e);
      if (my !== gen.current || !failure) return;
      setConnectionError(failure.connectionError);
      // Failed reads must not destroy the last readable result or its drafts.
      setReadError(failure.readError);
    } finally { if(my===gen.current) {reading.current=null;setLoading(false);} }
  }, [tab.id, tab.connId, tab.schema, tab.table, tab.trail, tableRef, q, order, isView, cols, pk, resetDrafts, beginRead, setQuerySql, setReadError]);

  // 等字段（主键）读到再查，否则默认排序会先空后有，多查一次
  useEffect(() => {
    if (cols && q) void load();
  }, [cols, q, load]);

  /** 翻页 / 改查询条件 / 重新查询前：有未写回的格子时先问一句，别静默丢（规则见 lib/tableDiscard）。 */
  const confirmDiscard = () => askDiscardEdits(changed.size + Number(ui.pendingInput), drafts.pending);

  // 登记改动数 + 提交/回滚后重读（含「先问一句」）；细节见 hooks/useTableTabSync。
  useTableTabSync(tab.id, tab.connId, dirtyCount, confirmDiscard, load);

  const reconnect = async () => {    setLoading(true);
    try {
      if (await reconnectSession(tab.connId, null)) {
        setConnectionError({ code: "other", message: "已重新连接，请重新读取表数据。" });
      }
    } catch (e) {
      toast(friendlyDbError(e), "error");
    } finally {
      setLoading(false);
    }
  };

  /** 翻页 / 换条件。返回 `false` = 用户在「丢弃未保存的修改？」里取消了。 */
  const navTo = async (next: NonNullable<typeof q>): Promise<boolean> => {
    if (!(await confirmDiscard())) return false;
    setLoading(true); setQ(next);
    return true;
  };

  // 相同条件也重新查，让用户读到其他会话的最新改动。
  const apply = async (where:string,order:string,params:BoundCell[]) => {
    const next = {where,order,params,page:0,pageSize:q?.pageSize};
    if (!q || q.page !== 0 || q.where !== where || q.order !== order || JSON.stringify(q.params) !== JSON.stringify(params)) return navTo(next);
    if (!(await confirmDiscard())) return false;
    await load();
    return true;
  };
  const viewRows = drafts.rows ?? [];
  // 先确认丢弃草稿，再清除恢复提示和查询记忆。
  const clearRestored = async () => {
    const next = { where: "", order: "", params: [], page: 0, pageSize: q?.pageSize };
    if (!(await navTo(next))) return;
    setRestored(false);
    if (tab.connId && !tab.trail?.length) saveTableView(tab.connId, tableRef, { ...next, filterKey });
  };
  // 大文本「加载完整值」按主键定位这一行；没有主键 / 主键为 NULL 时不给入口。
  const lob = tab.connId && page ? tableLobSource({ connId: tab.connId, tableRef, page, pk }) : undefined;
  // 计划在 render 期算（界面要显示条数），但异常不会穿到 React：见 useTablePlan。
  const { changes, error: planError } = useTablePlan({
    tableRef, page, pk, changed, drafts: drafts.drafts, deleted: drafts.deleted,
  });

  const save = useTableSave({
    tab, page, pk, cols, changes, sqls:changes.map(c=>c.sql), drafts,
    readonly, txLost: transaction.lost,
    onCommitted: change => {
      setChanged(current => { const next = new Map(current); change.cells.forEach(c => next.delete(`${change.row}:${c.column}`)); return next; });
      setData(current => current && "rows" in current
        ? { ...current, rows: current.rows.map((row, i) => i === change.row
          ? row.map((v, c) => change.cells.some(x => x.column === c) ? change.cells.find(x => x.column === c)!.after : v)
          : row) }
        : current);
    },
    setSaving, setPreview, setConflict,
    setConflictValues: value => setUi(current => ({ ...current, conflictValues: value })),
    setConnectionError, load,
  });
  const openPreview = useSaveShortcut(() => setPreview(true), active && editable, tab.id, dirtyCount > 0);

  const content = (query?: ReactNode, conditions?: ReactNode) => (
    <TableDataChrome query={query} conditions={conditions} hasResult={!!page && !!q} transfer={{ onImport, importBlocked, onExport, exportBlocked }} reveal={feedback.reveal} feedback={feedback.chrome}>{toolbarTarget => <>
      {active && ui.relationRow && page && <TableRelations tab={tab} columns={page.columns} row={ui.relationRow} onClose={()=>setUi(v=>({...v,relationRow:null}))} />}
      {active && followup && page && <TableFollowupHost tab={tab} tableRef={tableRef} order={order}
        context={page.context} followup={followup} onClose={() => setFollowup(null)} />}
      {restored && q && <TableRestoreNotice where={q.where} page={q.page} onClear={() => void clearRestored()} />}
      <TableDataStatus
        conflict={conflict} conflictValues={ui.conflictValues} connectionError={connectionError}
        saving={saving} loading={loading} hasData={!!page} errorText={readError}
        waiting={feedback.waiting}
        onReloadConflict={() => void (async () => { if (await confirmDiscard()) { setConflict(""); await load(); } })()}
        onReconnect={() => void reconnect()} onRetry={() => void load()}
      />
      {page && <ResultContextNotice tabId={tab.id} context={page.context} />}
      {page && q && (
        <ResultTable editOwner={tab.id} toolbarTarget={toolbarTarget} tableTransfer={{ onImport, importBlocked, onExport, exportBlocked }}
          columnKeys={columnKeys}
          key={page.at}
          columns={page.columns}
          rows={viewRows} originalRows={page.originalRows ?? page.rows}
          table={tableRef.toLowerCase()}
          layoutKey={`${tab.connId}:${tableRef.toLowerCase()}`}
          {...sources}
          connId={tab.connId}
          onRelated={!resultTargetIssue(page.context, connOf(tab.connId), rtOf(tab.connId).currentSchema ?? rtOf(tab.connId).info?.schema)
            ? row=>setUi(v=>({...v,relationRow:row})) : undefined}
          requery={saving || loading || txLocked || connectionError ? undefined : match => {
            const query = resultFilterQuery(tableQuerySql(tableRef, "", ""), page.columns, match);
            if (!query) { toast("此列无法生成数据库筛选条件，可换一个普通字段。", "info"); return; }
            setFollowup({ ...query, title: "按条件查整表", sql: tableQuerySql(tableRef, query.predicate, order) });
          }}
          zh={zh}
          lob={lob}
          meta={<>第 {page.pageNumber} 页 · <b>{thousands(page.rows.length)}</b> 行 · {page.ms} ms</>}
          edit={editable ? {
            canEdit: (c, r) => tableCellEditable(page.columns, page.rows, pk, c, r),
            blockedReason: c => pk.includes(page.columns[c]?.name) ? "已有行的主键不可修改" : "字段类型或预览值不可直接编辑",
            changed, onPendingChange,
            onEdit: edits.setCell,
            onResetCell: edits.resetCell,
            onEditMany: edits.setCells,
            onAddRow: () => drafts.add(), rowHistory: drafts.history,
            onCloneRow: (r) => edits.cloneRow(r, page.columns.flatMap((c, i) => pk.includes(c.name) ? [i] : []), page.columns, viewRows[r]?.map((value, c) => changed.has(`${r}:${c}`) ? changed.get(`${r}:${c}`)! : value)),
            rowState: drafts.status,
            isDraftRow: (r) => r >= page.rows.length,
            rowIdentity: r => r >= page.rows.length ? drafts.drafts[r - page.rows.length]?.id : page.rows[r],
            onDeleteRow: (r) => drafts.removeRow(r),
            onRestoreRow: (r) => drafts.restoreRow(r),
          } : undefined}
          blockedHint={tableBlockedHint({ readonly, isView, pk })}
          tools={gridEdit => <>
            {baseline && <ResultBaselineSummary />}
            <button type="button" className="dbx-btn ghost" aria-label="新增行" title="新增行" disabled={!editable} onClick={() => gridEdit?.onAddRow?.()}><Icon name="plus" size={16} aria-hidden="true" /><span className="dbx-action-label">新增行</span></button>
          </>}
          changeReview={locate => <DbWritebackDialog open={active && preview} changes={changes} columns={page.columns} rows={viewRows} pk={pk} zh={zh}
            target={page.context.source + " · " + tableRef} autoCommit={transaction.tx?.autoCommit} saving={saving} error={planError || (!editable ? "当前不可写回，请核对连接和编辑权限。" : undefined)}
            onUndo={edits.undoChange} onUndoAll={() => { setChanged(new Map()); drafts.reset(); }} onSubmit={() => void save()}
            onClose={() => setPreview(false)} onLocate={locate} />}
          foot={
            <>
              {!preview && <TableEditTools count={changes.length} dirty={dirtyCount > 0} error={planError ? "无法写回：" + planError : undefined}
                editable={editable} saving={saving} preview={preview} onUndo={() => { setChanged(new Map()); drafts.reset(); }}
                onTogglePreview={() => preview ? setPreview(false) : openPreview()} onSave={openPreview} />}

              <TableDataFooter rows={page.rows.length} elapsedMs={page.ms} related={!!tab.trail?.length}
                pageNumber={page.pageNumber} complete={page.pageNumber===1 && !page.hasNext}
                pageSize={tableView.current?.pageSize ?? PAGE} pageSizeDisabled={loading || saving || txLocked}
                onPageSize={size=>void navTo({...tableView.current!,page:0,pageSize:size})}
                previousDisabled={saving || loading || page.pageNumber===1} nextDisabled={saving || loading || !page.hasNext}
                onPrevious={()=>void navTo({...tableView.current!,page:page.pageNumber-2})} onNext={()=>void navTo({...tableView.current!,page:page.pageNumber})}
                hint={tableFootHint({ readonly, isView, pk, editable, timeoutSec })} />
            </>
          }
        />
      )}
      <TxBar transaction={transaction} actions />
    </>}</TableDataChrome>
  );
  return cols ? <TableFilterBar connId={tab.connId} table={tab.table} filterScope={tableRef}
    appliedQuery={page ? tableView.current : null} cols={cols} disabled={saving || loading || txLocked} busy={loading}
    timeoutSec={timeoutSec} onTimeout={n=>patchTab(tab.id,{timeoutSec:n})} onApply={apply} render={content} /> : content();
}
