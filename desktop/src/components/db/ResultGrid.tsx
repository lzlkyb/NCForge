import { useEffect, useId, useMemo, useLayoutEffect, useRef, useState, useSyncExternalStore, type ClipboardEvent, type CSSProperties, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { flushSync } from "react-dom";
import { selectionBounds } from "../../lib/gridViewport";
import { cellStyleOf, useColumnWindow } from "../../hooks/useColumnWindow";
import { gridCodec } from "../../lib/cellCodec";
import type { Cell, ColumnMeta } from "../../lib/dbApi";
import { isNumericType } from "../../lib/resultExport";
import { initialWidths, rowNumberWidth, type SortState } from "../../lib/resultView";
import { copyText, isEditableTarget, isImeComposing } from "../../lib/utils";
import { toast } from "../ui/toast";
import { ResultGridHeader } from "./ResultGridHeader";
import type { ResultColumnKeys } from "../../lib/resultColumnKeys";
import { Icon } from "../ui/icon";
import { GridPasteReview } from "./GridPasteReview";
import { GridTextEditor } from "./GridTextEditor";
import { useGridEditor } from "../../hooks/useGridEditor";
import { GridRows } from "./GridRows";
import { useResultGridNavigation } from "../../hooks/useResultGridNavigation";
import { useGridRowLayout } from "../../hooks/useGridRowLayout";
import { useGridDensityScroll } from "../../hooks/useGridDensityScroll";
import { shouldLoadMore } from "../../lib/gridLoadMore";
import { DENSITY_HEAD_H, DENSITY_ROW_H, getUiDensity, subscribeUiDensity } from "../../lib/uiDensity";
import { getFontRevision, subscribeFonts } from "../../lib/fonts";
import { useScrollFrame } from "../../hooks/useScrollFrame";
import { useGridSelectionDrag } from "../../hooks/useGridSelectionDrag";
import { useGridColumnResize } from "../../hooks/useGridColumnResize";
import { retainViewport } from "../../lib/scrollViewport";
import { selectionText, type Selection } from "../../lib/dbResultTools";
import "../../db-grid-inspector.css";
import "../../db-editing.css";

const OVERSCAN = 12; // 可视区上下多渲染的行数，滚得快时不露白
const NO_DECODE_COLUMNS: string[] = [];
/** 距底部还有多少 px 就当作「滚到底」：一屏的 1/4，手指一拨就能续取。 */
const LOAD_MORE_MARGIN = 96;

export type { CellPos, GridEdit, ResultGridApi } from "./gridEdit";
import type { CellPos, GridEdit, ResultGridApi } from "./gridEdit";

/**
 * 结果表：手写虚拟滚动（只渲染可视行）、表头排序、拖/双击自适应列宽、单元格选择与编辑。
 *
 * 排序 / 筛选的结果由父组件以 `order` 传入（复制 / 导出要用同一个顺序）。
 * NULL 斜体灰字与空串区分；数字右对齐。
 */
export function ResultGrid({ columns, columnKeys, rows, order, sort, onSort, onHeaderMenu, sel, onSel, onDetail, edit, blockedHint, zh, visible, frozen, widthOverrides, onWidths, selection, empty, onCopy, onCellMenu, onRowMenu, apiRef, decoded = NO_DECODE_COLUMNS, raw = NO_DECODE_COLUMNS, wrap: wrapProp, hasMore, loadingMore, onLoadMore, idPrefix = "dbx-cell" }: {
  columnKeys?: readonly (ResultColumnKeys | undefined)[];
  apiRef?: Ref<ResultGridApi>;
  columns: ColumnMeta[];
  rows: Cell[][];
  order: number[];
  sort: SortState | null;
  empty?: ReactNode; onCopy?: () => void; onCellMenu?: (r:number,c:number,x:number,y:number) => void; idPrefix?: string;
  onSort: (col: number) => void;
  /** 表头右键（A3：让数据库重排整表）。不传就没有这个入口。 */
  onHeaderMenu?: (col: number, x: number, y: number) => void;
  onRowMenu?: (row: number, x: number, y: number) => void;
  sel: CellPos | null;
  onSel: (p: CellPos, extend?:boolean) => void;
  visible: number[]; frozen: string[]; widthOverrides: Record<string,number>; onWidths: (col:number,width:number)=>void; selection:Selection|null;
  decoded?: string[]; // 已开启「按编码解码显示」的列名，开关在列头右键菜单
  raw?: string[];
  /** 打开单元格详情（F4 / 右键「查看完整值」/ 工具栏按钮）。双击不触发。 */
  onDetail?: () => void;
  edit?: GridEdit;
  /** 不能编辑的原因；`edit` 缺失或这格不可改时双击会先提示一次。 */
  blockedHint?: string;
  /** 列名（小写）→ NC 中文名，表头悬停显示。 */
  zh?: Record<string, string>;
  /** 自动换行：长文本按列宽折行，行高随之变高（几何走 `useGridRowLayout`）。 */
  wrap?: boolean;
  /** 还有更多行没取（续取入口出现的原因）。 */
  hasMore?: boolean;
  loadingMore?: boolean;
  /** 滚到底时自动续取；不传 = 这个结果不支持（表页分页 / 已取完）。 */
  onLoadMore?: () => void;
}) {
  const density = useSyncExternalStore(subscribeUiDensity, getUiDensity);
  const fontRevision = useSyncExternalStore(subscribeFonts, getFontRevision);
  const ROW_H = DENSITY_ROW_H[density];
  const HEAD_H = DENSITY_HEAD_H[density];
  const wrap = !!wrapProp;
  const boxRef = useRef<HTMLDivElement>(null);
  const helpId = useId();
  const preciseTop = useRef(0);
  /** 续取过的行数：滚到底触发一次后要等新行真的到达才会再触发。 */
  const loadedAt = useRef(rows.length);
  const [widths, setWidths] = useState<number[]>(() => initialWidths(columns, rows));
  const [scroll, setScroll] = useState({ top: 0, height: 400, left: 0, width: 800 });
  // 新结果的第一帧里 effect 还没重算列宽：先按新列现算一份，避免宽度对不上
  const ws = useMemo(() => widths.length === columns.length ? widths : initialWidths(columns, rows), [widths, columns, rows]);
  // 列宽拖拽 / 双击自适应：窗口监听与拖拽态收在 hook 里（widths 状态与「换列回顶」的逻辑还在这儿）。
  const { resizing, resize, fit } = useGridColumnResize({ columns, rows, ws, widths, setWidths, onWidths });

  const colKey = columns.map((c) => c.name).join("|");
  const colKeyRef = useRef(colKey);
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const height = el.clientHeight, width = el.clientWidth;
      // A hidden result keeps its last real viewport. Zeroing it would rebuild the virtual rows twice per tab switch.
      if (height && width) setScroll(s => s.height === height && s.width === width ? s : ({ ...s, height, width }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // 换行时行高不固定：行高按 rows 下标测、偏移按 order 累加；拖列宽期间冻结测量，pointerup 后再重算一次。
  const layout = useGridRowLayout({ rows, columns, widths: ws, order, wrap, rowH: ROW_H, frozen: resizing });
  // 切密度保留当前首行：按总高比例换算 scrollTop（依赖数组在渲染时求值，必须放在 layout 之后）。
  useGridDensityScroll({ boxRef, rowH: ROW_H, total: layout.total, preciseTop,
    onScrollTop: (top, height) => setScroll(s => ({ ...s, top, height })) });
  const codec = useMemo(() => gridCodec(columns, rows, order, decoded, raw), [columns, rows, order, decoded, raw]);
  const numeric = useMemo(() => columns.map((c) => isNumericType(c.type)), [columns]);
  const rnW = rowNumberWidth(rows.length);
  const total = rnW + visible.reduce((n,c)=>n+ws[c],0);
  const bounds = useMemo(() => selectionBounds(order,visible,selection), [order,visible,selection]);
  const { first, last } = layout.range(scroll.top, scroll.height, OVERSCAN);
  // 列预算内全部常驻（横向滚动纯 CSS 平移），超预算才按一屏宽缓冲虚拟化 —— 两档的判据见 hook。
  const { fullColumns, viewport, padX, committedLeft } = useColumnWindow({ visible, ws, frozen, columns, rowWidth: rnW, rowWindow: last - first, scroll });
  const cellStyle = cellStyleOf(viewport);
  const selIndex = useMemo(() => sel ? order.indexOf(sel.r) : -1, [order, sel]);
  // 活动格滚出可视区时 aria-activedescendant 会指向不存在的 id
  const activeCell = sel && viewport.some(c=>c.column===sel.c) && selIndex >= first && selIndex < last ? `${idPrefix}-${sel.r}-${sel.c}` : undefined;
  /** 滚动状态的唯一落点：rAF 与同步提交两条路都走这里，几何只有一套。 */
  const syncScroll = (el: HTMLDivElement) => {
    if (el.closest("[hidden]")) return;
    preciseTop.current = el.scrollTop;
    committedLeft.current = el.scrollLeft;
    const next = { top: el.scrollTop, left: el.scrollLeft, height: el.clientHeight, width: el.clientWidth };
    setScroll(s => retainViewport(s, next, layout.average * OVERSCAN, padX));
    // 续取：离底部不到 `LOAD_MORE_MARGIN` 就算「滚到底」。`loadedAt` 记住上次触发时的
    // 行数，新行没到之前不重复发——否则一次滚动能连发十几次请求（判据见 gridLoadMore）。
    if (onLoadMore && shouldLoadMore(el, { hasMore: !!hasMore, loading: !!loadingMore, rowsChanged: rows.length !== loadedAt.current, margin: LOAD_MORE_MARGIN })) {
      loadedAt.current = rows.length;
      onLoadMore();
    }
  };
  const scrollFrame = useScrollFrame(() => { const el = boxRef.current; if (el) syncScroll(el); });
  // 鼠标框选 + 边缘自动滚动：拖拽监听与「当前 order/layout」的 ref 刷新收在 hook 里。
  const startSelectionDrag = useGridSelectionDrag({ rnW, headH: HEAD_H, fullColumns, order, layout, onSel, visible, sort });
  const reveal = (c: number, rowIndex?: number) => {
    const el = boxRef.current, ci = visible.indexOf(c);
    if (!el || ci < 0) return;
    const width=el.clientWidth || scroll.width, height=el.clientHeight || scroll.height;
    const x=rnW+visible.slice(0,ci).reduce((n,k)=>n+ws[k],0);
    const frozenWidth=rnW+visible.filter(k=>frozen.includes(columns[k].name)).reduce((n,k)=>n+ws[k],0);
    if (!frozen.includes(columns[c].name)) {
      if (x < el.scrollLeft+frozenWidth) el.scrollLeft=Math.max(0,x-frozenWidth);
      else if (x+ws[c] > el.scrollLeft+width) el.scrollLeft=x+ws[c]-width;
    }
    if (rowIndex !== undefined) {
      // 行高不固定：用累计偏移定位，`行号 × 行高` 在换行模式下会滚错行。
      // 偏移按显示顺序（`rowIndex`）取，行高按 `rows` 下标取——两者在排序/筛选后不同。
      const y = layout.offsetAt(rowIndex);
      const h = layout.heights[order[rowIndex]] ?? ROW_H;
      // 两个方向都要让出吸顶表头（`HEAD_H`）：向上只写 `scrollTop = y` 会把目标行
      // 送进表头覆盖的那条带子里，选区框与活动格都看不见，用户以为「跳过去了但没显示」。
      if (y < el.scrollTop) el.scrollTop = Math.max(0, y - HEAD_H);
      else if (y+h > el.scrollTop+height-HEAD_H) el.scrollTop=y+h-height+HEAD_H;
    }
    // Programmatic focus can cross a virtual row/column boundary before the scroll event arrives.
    committedLeft.current = el.scrollLeft;
    scrollFrame.flush();
  };

  const { editing, valueAt, setValue, restoreValue, commitEdit, cancelEdit, tabEdit, textOpen, setTextOpen, editHint, setEditHint, startEdit, typeInto, openText, paste, pastePlan, pasteStale, applyPaste, cancelPaste } =
    useGridEditor({ rows, columns, order, visible, edit, onSel, reveal, boxRef, sel, bounds, onDetail, blockedHint });
  /** 格内「…」按钮：先把选区落到这一格，再开详情（详情面板按 `sel` 取值）。 */
  const openCellDetail = (r: number, c: number) => { onSel({ r, c }); onDetail?.(); };

  const copySelection = () => {
    if (!sel) return;
    if (onCopy) { onCopy(); return; }
    const text=selection ? selectionText(rows,order,visible,selection,valueAt) : String(valueAt(sel.r,sel.c) ?? "");
    void copyText(text, () => toast("已复制选区", "success"), (e) => toast(`复制失败：${e}`, "error"));
  };
  const navigation=useResultGridNavigation({boxRef,sel,visible,order,reveal,onSel,onSort,onHeaderMenu,onCellMenu,
    editing:!!editing,onOpen:startEdit,onCopy:copySelection,onPasteText:paste,apiRef});
  /**
   * F4 看完整值；Esc 只由当前输入框或最内层弹层处理。
   * F4 而不是 Enter/F2：那两个是「进入编辑」，两者不该混在一起。
   */
  const onGridKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(e.nativeEvent)) return;
    if (e.key === "F4" && onDetail) { e.preventDefault(); onDetail(); return; }
    // 可打印字符（长度 1、不带修饰键）直接进入编辑：仅修改活动格。
    // 放在 navigation 之前：方向键、Home/End 这些 length>1，天然不会撞上。
    // `Enter` 也要排除——它 length 也是 1，但语义是「进入 / 提交」，
    // Shift+Enter 还要打开大文本编辑框，被这里捕获就再也到不了那一分支。
    // IME 必须用 `isImeComposing`：组词中的第一个字母在 Safari 上 `isComposing` 仍是
    // false、只有 `keyCode === 229`，光判前者会把中文输入法的首字母吃掉并直接进编辑。
    if (!editing && e.target === e.currentTarget && sel && edit && e.key.length === 1 && e.key !== "Enter" && !e.ctrlKey && !e.metaKey && !e.altKey
      && !isImeComposing(e.nativeEvent) && edit.canEdit(sel.c, sel.r)) { e.preventDefault(); typeInto(e.key); return; }
    if (!editing && sel && edit && e.key === "Enter" && (e.shiftKey || e.altKey) && edit.canEdit(sel.c, sel.r)) {
      e.preventDefault(); openText(); return;
    }
    navigation.onKey(e);
  };
  /** Ctrl+V：把剪贴板里那一块从活动格铺开（口径见 `useGridTyping.paste`）。 */
  const onPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    if (isEditableTarget(e.target)) return;
    const text = e.clipboardData.getData("text/plain");
    if (!text || !paste(text)) return;
    e.preventDefault();
  };
  // 只有列变了才回顶并结束编辑；拖列宽也会换 widthOverrides 引用，无差别重置会丢滚动位置和编辑中的值
  useEffect(() => {
    setWidths(initialWidths(columns, rows).map((w, c) => widthOverrides[columns[c].name] ?? w));
    if (colKeyRef.current === colKey) return;
    colKeyRef.current = colKey; cancelEdit(); boxRef.current?.scrollTo({ top: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [colKey, widthOverrides, fontRevision]);
  return (
    <>
    <div
      ref={boxRef}
      className="dbx-grid"
      style={{ "--dbx-row-h": `${ROW_H}px`, "--dbx-head-h": `${HEAD_H}px` } as CSSProperties}
      tabIndex={0}
      role="grid"
      aria-multiselectable
      aria-label="查询结果"
      aria-describedby={helpId}
      aria-keyshortcuts={onCellMenu ? "Control+A Meta+A Alt+ArrowUp Shift+F10" : "Control+A Meta+A Alt+ArrowUp"}
      aria-rowcount={order.length+1}
      aria-colcount={visible.length+1}
      aria-activedescendant={activeCell}
      onKeyDown={onGridKey}
      // WebView 菜单或系统复制命令可能只发 copy 事件，不发 Ctrl+C 的 keydown。
      onCopy={e=>{if (!editing && sel && (e.target===e.currentTarget || e.target instanceof HTMLElement && e.target.getAttribute("role")==="rowheader") && !window.getSelection()?.toString()) {e.preventDefault();copySelection();}}}
      onPaste={onPaste}
      onPointerDown={startSelectionDrag}
      onScroll={event => {
        const el = event.currentTarget;
        preciseTop.current = el.scrollTop;
        // 跨出行或列缓冲区时在 scroll 事件内补齐，避免把空窗口留给下一帧；
        // 缓冲区内的像素微移仍走 rAF，原生滚动不必逐像素同步提交 React。
        if (Math.abs(el.scrollLeft - committedLeft.current) > padX / 2 ||
          Math.abs(el.scrollTop - scroll.top) > layout.average * OVERSCAN / 2) {
          scrollFrame.cancel();
          flushSync(() => syncScroll(el));
        } else {
          scrollFrame.schedule();
        }
      }}
    >
      <span id={helpId} className="dbx-grid-instructions">方向键移动，Shift 扩选，Ctrl+A 全选已加载数据，Ctrl+C 复制，F4 查看完整值；Enter 或 F2 进入编辑，Tab 移动或离开网格，Shift+Enter 打开大文本编辑框。Alt+上箭头进入表头；表头左右键换列，Enter 排序，{onHeaderMenu && "Shift+F10 或菜单键打开菜单，"}下箭头返回数据，Esc 返回原活动格。</span>
      <div className="dbx-grid-inner" style={{ width: total, height: HEAD_H + layout.total }}>
        <ResultGridHeader columns={columns} columnKeys={columnKeys} sort={sort} zh={zh} order={order} visible={visible} viewport={viewport}
          bounds={bounds} total={total} rnW={rnW} cellStyle={cellStyle} navigation={navigation}
          onSel={onSel} onSort={onSort} onHeaderMenu={onHeaderMenu} resize={resize} fit={fit} codec={codec} />
        <GridRows
          rows={rows} order={order} idPrefix={idPrefix}
          first={first}
          last={last}
          layout={layout}
          rowH={ROW_H}
          headH={HEAD_H}
          total={total}
          rnW={rnW}
          viewport={viewport}
          visible={visible}
          bounds={bounds}
          sel={sel}
          editing={editing}
          textOpen={textOpen}
          numeric={numeric}
          wrap={wrap}
          valueAt={valueAt}
          cellStyle={cellStyle}
          edit={edit}
          codec={codec}
          onSel={onSel}
          onCellMenu={onCellMenu}
          onRowMenu={onRowMenu}
          startEdit={startEdit}
          onOpenDetail={onDetail ? openCellDetail : undefined}
          boxRef={boxRef}
          onCellEditor={{ onTab: tabEdit, onChange: setValue, onCommit: () => commitEdit(), onCancel: cancelEdit, onCommitMove: (dr, dc) => commitEdit([dr, dc]), onExpand: () => setTextOpen(true) }}
        />
      </div>
      {order.length === 0 && <div className="dbx-grid-empty" role="status" style={{top:HEAD_H}}>{empty ?? "没有匹配的行"}</div>}

    </div>
      {textOpen && editing && <GridTextEditor key={editing.pos.r + ":" + editing.pos.c} column={columns[editing.pos.c]?.name ?? ""} row={order.indexOf(editing.pos.r) + 1} original={String(rows[editing.pos.r]?.[editing.pos.c] ?? "NULL")} value={editing.value} onChange={setValue} onApply={value => { if (commitEdit(undefined, value)) { onSel(editing.pos); setTextOpen(false); } else setEditHint("编辑目标已变化，请先取消当前输入再重新复核"); }} onClose={initial => { if (restoreValue(initial)) onSel(editing.pos); setTextOpen(false); }} />}
    {editHint && <div className="dbx-grid-edit-hint" role="status"><span>{editHint}</span><button type="button" className="dbx-btn ghost" aria-label="关闭编辑说明" onClick={() => setEditHint("")}><Icon name="close" size={16} /></button></div>}
    <GridPasteReview plan={pastePlan} stale={pasteStale} onApply={applyPaste} onClose={cancelPaste} />
    </>
  );
}
