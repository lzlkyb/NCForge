import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "../../db-data-chrome.css";
import { ResultDisplayOptions } from "./ResultDisplayOptions";
import { ResultSecondaryActions } from "./ResultSecondaryActions";
import type { TableTransfer } from "./TableTransferActions";
import { useResultOrder } from "../../hooks/useResultOrder";
import { useResultReviewLocation } from "../../hooks/useResultReviewLocation";
import { useGridUndo } from "../../hooks/useGridUndo";
import { GridFillDialog } from "./GridFillDialog";
import { selectionBounds } from "../../lib/gridViewport";
import { reconcileGridSelection } from "../../lib/gridSelection";
import { Icon } from "../ui/icon";
import { ContextMenu } from "../workspace/ContextMenu";
import { ResultGrid, type GridEdit, type ResultGridApi } from "./ResultGrid";
import { CellDetail } from "./CellDetail";
import { binaryColumn } from "../../lib/cellCodec";
import type { Cell, ColumnMeta } from "../../lib/dbApi";
import { lobLoaderFor } from "../../lib/lobLoader";
import { ResultTransfer, type ResultTransferApi } from "./ResultTransfer";
import type { TransferSource } from "../../lib/resultTransferContext";
import { quickCopyTransfer } from "../../lib/resultTransferQuick";
import { nextSort, type SortState, type ValueFilter } from "../../lib/resultView";
import { useResultMenus } from "../../hooks/useResultMenus";
import "../../db-operations.css";
import { ResultColumnFilter } from "./ResultColumnFilter";
import { ResultViewState } from "./ResultViewState";
import { ResultFooter } from "./ResultFooter";
import { ResultJumpDialog } from "./ResultJumpDialog";
import { Dialog, DialogHeader, DialogTitle } from "../ui/dialog";
import { resultKeyLabel, type ResultColumnKeys } from "../../lib/resultColumnKeys";

/**
 * 结果表 + 工具条（筛选 / 复制为… / 导出 / 详情）+ 底栏。SQL 控制台与表页共用。
 *
 * 复制与导出都按「当前显示顺序」（筛选、排序之后的），所见即所得。
 *
 * **排序口径**（A3）：表头点击的排序与筛选都只作用于**已经取到的行**。一旦真的排了
 * 或筛了，结果条上就出现「仅作用于已取的 N 行」；要让数据库重排整表，走表头右键的
 * 「重排并重查」（`onServerSort`）。
 */
import { GridColumns } from "./GridColumns";
import { ResultCompare } from "./ResultCompare";
import { ResultSource } from "./ResultSource";
import { gridColumns, buildResultFrame, type Selection, type GridLayout, type ResultSnapshot } from "../../lib/dbResultTools";
import { thousands } from "../../lib/db"; import { isImeComposing } from "../../lib/utils";
import { useResultTableUi } from "../../hooks/useResultTableUi";
import { useResultGridLayout } from "../../hooks/useResultGridLayout";
import type { ResultFilterMatch } from "../../lib/dbResultFollowup";
import type { QueryReviewSource } from "../../lib/dbQueryReview";
import type { LobSource } from "../../lib/resultLobSource";
export type { LobSource };
export function ResultTable({ columns, columnKeys, rows, originalRows, meta, table, edit: sourceEdit, blockedHint, zh, tools, foot, changeReview, tabs, subbar, settings, running, onServerSort, transferSource, layoutKey, templateLayoutKey, legacyLayoutKey, initialLayout, onLayoutChange, snapshot, review, onRelated, lob, hasMore, loadingMore, onLoadMore, editOwner, requery, toolbarTarget, tableTransfer }: {
  toolbarTarget?: HTMLElement | null; tableTransfer?: TableTransfer;
  columns: ColumnMeta[];
  columnKeys?: readonly (ResultColumnKeys | undefined)[];
  layoutKey?:string; snapshot?:ResultSnapshot; connId?:string|null; onRelated?:(row:Cell[])=>void; editOwner?:string;
  templateLayoutKey?: string;
  legacyLayoutKey?: string;
  initialLayout?: GridLayout;
  onLayoutChange?: (value: GridLayout) => void;
  review?: QueryReviewSource;
  requery?: (match: ResultFilterMatch) => void;
  /** 大文本「加载完整值」的上下文；不传 = 这个结果不支持（表页 / 非查询结果）。 */
  lob?: LobSource;
  rows: Cell[][];
  originalRows?: Cell[][];
  /** 结果条左侧的说明：行数 / 耗时。 */
  meta: ReactNode;
  /** 复制为 INSERT 时用的表名。 */
  table: string;
  edit?: GridEdit;
  /** 结果不可编辑的原因：双击时提示一次，不让人对着「没反应」猜。 */
  blockedHint?: string;
  zh?: Record<string, string>;
  /** 结果条右侧额外的按钮（表页的保存 / 预览 SQL）。 */
  tools?: ReactNode | ((edit: GridEdit | undefined) => ReactNode);
  foot?: ReactNode;
  changeReview?: (locate: (row: number, column: number) => void) => ReactNode;
  /** 结果标签（SQL 控制台传；表页没有），放在结果条最左边。 */
  tabs?: ReactNode;
  /** 条件出现的副条：多结果集 / 导出进度。 */
  subbar?: ReactNode;
  /** 结果条最右侧的设置入口（查询设置齿轮）。 */
  settings?: ReactNode;
  /** 执行中：结果条右侧转圈。 */
  running?: boolean;
  /** 让数据库重排整表并重查；不传 = 这个结果不支持（表页 / 非 SELECT）。 */
  onServerSort?: (col: number, dir: "asc" | "desc") => void;
  transferSource?: TransferSource;
  /** 还有更多行没取（分页结果）：滚到底自动续取，工具条显示加载态。 */
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
}) {
  const [filter, setFilter] = useState("");
  const { edit, undo, canUndo, redo, canRedo } = useGridUndo(sourceEdit, rows);
  const gridApi = useRef<ResultGridApi | null>(null);
  const transferApi = useRef<ResultTransferApi | null>(null);
  const filterInput = useRef<HTMLInputElement>(null);
  const [sort, setSort] = useState<SortState | null>(null);
  /** 「以此值筛选」：只在一列里做整值相等，和关键字筛选可以叠加。 */
  const [valueFilter, setValueFilter] = useState<(ValueFilter & { original?: Cell }) | null>(null);
  /** 关键字筛选 / 排序 / 值筛选一起清掉：状态条与「计算失败」两处都要，别写成两份。 */
  const clearView = () => { setFilter(""); setSort(null); setValueFilter(null); };
  const [selection,setSelection] = useState<Selection|null>(null);
  const [selectionAdjusted, setSelectionAdjusted] = useState(false);
  const sel=selection?.end ?? null;
  const singleCell = sel && selection?.anchor.r === sel.r && selection.anchor.c === sel.c ? sel : null;
  const chosenValue = singleCell && !edit?.isDraftRow?.(singleCell.r) ? rows[singleCell.r]?.[singleCell.c] : undefined;
  const currentMatch = valueFilter?.original !== undefined ? { column: valueFilter.col, value: valueFilter.original, keyword: filter }
    : filter.trim() ? { keyword: filter } : singleCell && chosenValue !== undefined ? { column: singleCell.c, value: chosenValue } : null;
  const { layout, setLayoutOnly, fitAll, fitOne } = useResultGridLayout(columns, rows, { layoutKey, templateLayoutKey, legacyLayoutKey, initialLayout, onLayoutChange });
  const visible=useMemo(() => gridColumns(columns,layout), [columns,layout]);
  const setColumns=(value:GridLayout)=>{setLayoutOnly(value);setSelection(null);};
  const select=(p:{r:number;c:number},extend=false)=>{ setSelectionAdjusted(false); setSelection(current=>({anchor:extend && current ? current.anchor : p,end:p})); };
  const ui = useResultTableUi();
  const { filterOpen, columnOpen, detail, menu, columnFilter, fillOpen, jump, keyDetail, setFilterOpen, setColumnOpen, setDetail, setMenu, setFillOpen, setJump, setKeyDetail } = ui;
  const { order, pending, error: orderError, retry } = useResultOrder(rows, columns, filter, sort, valueFilter);
  const selectionView = useRef({ order, visible, rows });
  useLayoutEffect(() => {
    const previous = selectionView.current;
    selectionView.current = { order, visible, rows };
    if (!selection || (previous.order === order && previous.visible === visible && previous.rows === rows)) return;
    const sameRows = previous.rows === rows || previous.rows.every((row, index) => rows[index] === row);
    const next = sameRows ? reconcileGridSelection(selection, previous.order, previous.visible, order, visible) : null;
    if (next !== selection) {
      setSelection(next);
      setSelectionAdjusted(true);
      // 选区被排序 / 筛选改写了：守着旧格的详情和右键菜单都失去意义，一起收掉。
      setDetail(false);
      setMenu(null);
    }
  }, [order, visible, rows, selection, setDetail, setMenu]);
  const bounds = selectionBounds(order,visible,selection);
  const selectedKeys = keyDetail === null ? undefined : columnKeys?.[keyDetail];
  const locateChange = useResultReviewLocation({ order, visible, columns, layout, pending, clearView, setLayoutOnly, gridApi });
  const openJump = () => {
    if (!order.length || !visible.length) return;
    setJump({ row: String(sel ? Math.max(0, order.indexOf(sel.r)) + 1 : 1), column: String(sel ? Math.max(0, visible.indexOf(sel.c)) + 1 : 1) });
  };
  const valueAt=(r:number,c:number)=>edit?.changed.has(`${r}:${c}`) ? edit.changed.get(`${r}:${c}`)! : rows[r][c];
  // 复制 / 导出 / 右键菜单共用的取数帧：数据、显示顺序、列名标签、来源说明。
  const frame = buildResultFrame({ columns, rows, originalRows, order, visible, selection, zh, transferSource, layoutKey, snapshot, table });
  const { cellMenu, rowMenu, headMenu } = useResultMenus({ frame, edit, valueAt, ui, layout, setLayout: setLayoutOnly, gridApi, transferApi,
    select, setSort, fitOne, fitAll, valueFilter, setValueFilter, requery, onServerSort, undo, canUndo, blockedHint });

  const selValue = sel ? valueAt(sel.r,sel.c) : undefined;
  // 详情面板要显示网格里那个「第 N 行」（排序/筛选后的显示序号）。
  // 直接用 `sel.r + 1` 是原始下标，筛选后会和网格对不上。
  const selRowNo = sel ? (order.indexOf(sel.r) >= 0 ? order.indexOf(sel.r) + 1 : sel.r + 1) : null;
  // 详情面板的「加载完整值」：行号用 `sel.r`（`rows` 下标，不是显示顺序），
  // 列名用原始列名——后端要靠它在定位 SQL 里取这一格。
  const lobLoader = lobLoaderFor(lob, sel?.r ?? null, sel ? columns[sel.c]?.name ?? "" : "", sel && binaryColumn(columns[sel.c]?.type) ? sel.c : undefined);
  const toolbar = (transfer: ReactNode) => {
    const controls = <div className="dbx-rbar dbx-result-tools" data-merged={!!toolbarTarget || undefined} role="toolbar" aria-label="结果操作">
        <div className="dbx-result-primary-actions">
        <button type="button" className="dbx-btn ghost dbx-filter-trigger" data-on={filterOpen || !!filter || !!valueFilter || undefined}
          title="仅筛选已加载的数据，不改变数据库查询条件 · 网格中 Ctrl+F" aria-label="筛选已加载行" aria-expanded={filterOpen || !!filter}
          onClick={()=>setFilterOpen(v=>!v)}><Icon name="search" size={16} /><span>筛选已加载行</span></button>
        <ResultDisplayOptions visible={visible.length} total={columns.length} templateLayoutKey={templateLayoutKey} layout={layout} onChange={setLayoutOnly} onColumns={() => setColumnOpen(true)} onFit={fitAll} />
        {typeof tools === "function" ? tools(edit) : tools}
        <span className="dbx-action-rule" />{transfer}
        <button type="button" className="dbx-btn ghost" data-on={detail || undefined} title="单元格详情 · F4" aria-label="单元格详情" aria-pressed={detail} onClick={()=>setDetail(!detail)}><Icon name="cellInspect" size={16} /></button>
        <ResultSecondaryActions>
            {requery && currentMatch && <button type="button" className="dbx-btn ghost" onClick={() => requery(currentMatch)}>数据库重查</button>}
            {onRelated && (requery || !snapshot) && sel && !edit?.isDraftRow?.(sel.r) && <button type="button" className="dbx-btn ghost" aria-label="关联记录" onClick={() => onRelated(rows[sel.r])}><Icon name="relation" size={16} />关联记录</button>}
            {edit?.onEditMany && <button type="button" className="dbx-btn ghost" disabled={!bounds} onClick={() => setFillOpen(true)}>填充选区…</button>}
            {edit?.onEditMany && <button type="button" className="dbx-btn ghost" disabled={!canUndo} onClick={undo} title="Ctrl+Z，仅撤销本地操作">撤销上次本地操作</button>}
            {edit?.onEditMany && <button type="button" className="dbx-btn ghost" disabled={!canRedo} onClick={redo} title="Ctrl+Y，仅重做本地操作">重做上次本地操作</button>}
            {snapshot && <ResultCompare snapshot={snapshot} related={onRelated && !requery ? {label:"关联记录",icon:"relation",disabled:!sel,onSelect:()=>sel && onRelated(rows[sel.r])} : undefined} />}
            <button type="button" className="dbx-btn ghost" title="跳转到行列 · Ctrl+G" aria-label="跳转到行列" disabled={!order.length || !visible.length} onClick={openJump}><Icon name="target" size={16} />跳转</button>
            {snapshot && <ResultSource snapshot={snapshot} meta={meta} review={review && { ...review, layout }} />}
            {settings}
        </ResultSecondaryActions>
        </div>
      </div>;
    return toolbarTarget ? createPortal(controls, toolbarTarget) : controls;
  };
  return (
    <div className="dbx-result-table" data-result-edit-owner={editOwner} onKeyDown={event=>{
      if (!(event.target instanceof HTMLElement) || !event.target.closest('[role="grid"]')
        || event.target.closest('input,textarea,[contenteditable="true"]')) return;
      if (isImeComposing(event.nativeEvent) || !(event.ctrlKey || event.metaKey) || event.shiftKey) return;
      const key = event.key.toLowerCase();
      if (key === "z" && canUndo) { event.preventDefault(); undo(); }
      else if (key === "y" && canRedo) { event.preventDefault(); redo(); }
      else if (key === "f") { event.preventDefault(); setFilterOpen(true); requestAnimationFrame(()=>filterInput.current?.focus()); }
      else if (key === "g" && order.length) { event.preventDefault(); openJump(); }
    }}>
      {tabs && <div className="dbx-result-head">{tabs}</div>}
      <ResultTransfer apiRef={transferApi} frame={frame} edits={edit?.changed} tableTransfer={tableTransfer} renderControls={toolbar} />
      {(filterOpen || filter) && <div className="dbx-result-filter-line"><input ref={filterInput} className="dbx-inp sm dbx-result-filter" value={filter}
        placeholder="仅筛选已加载行" aria-label="在结果中筛选" onChange={e=>{setFilter(e.target.value);setValueFilter(null);}} autoFocus={filterOpen}
        onKeyDown={e=>{if(e.key==="Escape"&&!isImeComposing(e.nativeEvent)){e.preventDefault();setFilter("");setFilterOpen(false);gridApi.current?.focusActive();}}} /></div>}
      <ResultViewState filter={filter} sort={sort} valueFilter={valueFilter} columns={columns}
        visibleCount={order.length} loadedCount={rows.length} pending={pending}
        serverSort={!!onServerSort} onClear={clearView} />
      {orderError && <div className="dbx-result-context-note" role="alert">{orderError}<button className="dbx-lk" type="button" onClick={retry}>重试计算</button><button className="dbx-lk" type="button" onClick={clearView}>清除筛选与排序</button></div>}
      {subbar && <div className="dbx-rsub">{subbar}</div>}
      <div className="dbx-rbody">
        <ResultGrid
          apiRef={gridApi} idPrefix={transferSource ? `dbx-cell-${transferSource.resultId.replace(/[^\w-]/g,"_")}` : undefined}
          columns={columns}
          columnKeys={columnKeys}
          rows={rows}
          empty={pending ? "正在计算结果…" : orderError ? "结果计算失败" : <><strong>{filter || valueFilter ? "筛选后没有匹配的行" : "查询返回 0 行"}</strong><span>{filter || valueFilter ? `已读取 ${thousands(rows.length)} 行，当前范围无匹配。` : "可调整查询条件后重新执行。"}</span>{(filter || valueFilter) && <button type="button" className="dbx-btn ghost" onClick={()=>{setFilter("");setValueFilter(null);}}>清除结果筛选</button>}</>}
          order={order}
          sort={sort}
          onSort={(c) => setSort(nextSort(sort, c))}
          onHeaderMenu={headMenu}
          sel={sel}
          onSel={select}
          selection={selection}
          onCopy={() => void quickCopyTransfer(frame,"tsv",false,edit?.changed)}
          onCellMenu={cellMenu}
          onRowMenu={rowMenu}
          visible={visible}
          frozen={layout.frozen}
          widthOverrides={layout.widths}
          decoded={layout.decoded}
          raw={layout.raw}
          wrap={layout.wrap}
          hasMore={hasMore}
          loadingMore={loadingMore}
          onLoadMore={onLoadMore}
          onWidths={(k,w)=>{const name=columns[k]?.name; if(name) setLayoutOnly({...layout,widths:{...layout.widths,[name]:w}});}}
          onDetail={() => setDetail(true)}
          edit={edit}
          blockedHint={blockedHint}
          zh={zh}
        />
        {detail && (
          <CellDetail
            keepGridFocus
            column={sel ? columns[sel.c] : null}
            zh={sel ? zh?.[columns[sel.c]?.name.toLowerCase()] : undefined}
            row={selRowNo}
            value={selValue === undefined ? null : selValue}
            empty={!sel}
            lob={lobLoader}
            sql={lob?.sql ?? snapshot?.sql}
            onClose={() => {setDetail(false);requestAnimationFrame(()=>gridApi.current?.focusActive());}}
          />
        )}
      </div>
      {changeReview?.(locateChange)}
      {fillOpen && <GridFillDialog rows={rows} columns={columns} order={order} visible={visible} bounds={bounds} edit={edit} onClose={() => setFillOpen(false)} />}
      <ResultFooter foot={foot} meta={meta} selectionAdjusted={selectionAdjusted} bounds={bounds} running={running} pending={pending} />
      {jump && <ResultJumpDialog value={jump} rowCount={order.length} columnCount={visible.length} onChange={setJump} onClose={() => setJump(null)} onJump={(row, column) => { setJump(null); requestAnimationFrame(() => gridApi.current?.goTo?.(row - 1, column - 1)); }} />}
      {columnOpen && <GridColumns columns={columns} zh={zh} layout={layout} onChange={setColumns} onClose={()=>setColumnOpen(false)} />}
      {columnFilter !== null && columns[columnFilter] && <ResultColumnFilter column={columns[columnFilter]} onClose={() => ui.setColumnFilter(null)} onApply={value => { setValueFilter({ col: columnFilter, value }); ui.setColumnFilter(null); }} />}
      {keyDetail !== null && <Dialog open ariaLabel="列约束详情" onClose={() => setKeyDetail(null)}>
        <DialogHeader><DialogTitle>{columns[keyDetail]?.name}</DialogTitle></DialogHeader>
        <p className="dbx-key-source">{columns[keyDetail]?.type} · {zh?.[columns[keyDetail]?.name.toLowerCase()] || "无中文说明"}</p>
        {selectedKeys && <p className="dbx-key-source">{selectedKeys.source}</p>}
        <ul className="dbx-key-details">{selectedKeys?.keys.map((key, index) =>
          <li key={index}>{resultKeyLabel(key)}</li>)}</ul>
        <p className="dbx-muted">约束来自源表。查询结果中同一个键值可能出现多次。</p>
        <div className="dbx-filter-actions"><button type="button" className="dbx-btn" onClick={() => setKeyDetail(null)}>关闭</button></div>
      </Dialog>}
      {menu && <ContextMenu className="dbx-operation-menu" x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  );
}
