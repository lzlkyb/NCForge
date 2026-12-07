import { memo, useMemo, useRef, type RefObject } from "react";
import { GridCellEditor } from "./GridCellEditor";
import { gridSelectionCell, gridSelectionHeading } from "../../lib/gridSelection";
import { CELL_TEXT_MAX, isWideText } from "../../lib/wideText";
import { isImeComposing } from "../../lib/utils";
import type { GridCodec } from "../../lib/cellCodec";
import type { Cell } from "../../lib/dbApi";
import type { CellPos, GridEdit } from "./gridEdit";
import type { selectionBounds } from "../../lib/gridViewport";
import type { CSSProperties } from "react";

/**
 * 结果网格的数据行（虚拟滚动的 `[first, last)` 区间）。
 *
 * 几何（行高 / 偏移 / 列位置）由父组件的 `useGridRowLayout` 与 `cellStyle` 算好传进来；
 * 滚动窗口变化时复用重叠行和单元格，避免重新格式化所有可见值。
 *
 * 每个格子有两种形态：正在编辑的贴一个 `GridCellEditor`，其余按值类型渲染。
 * 大文本编辑框开着（`textOpen`）时**不渲染**那个 input——它的 autoFocus 会和弹层的
 * textarea 抢焦点，input 一 blur 就提交，弹层跟着自己关了。
 */

interface GridRowsProps {
  order: number[]; idPrefix?: string;
  /** 可视区间（闭开区间），由 `layout.range` 算出。 */
  first: number;
  last: number;
  layout: { heights: number[]; offsetAt: (index: number) => number };
  rowH: number;
  headH: number;
  /** 表格总宽（行号列 + 各列宽）。 */
  total: number;
  rnW: number;
  viewport: { column: number; index: number; width: number; frozen: boolean; sticky: number; left: number }[];
  /** 全部可见列（列布局算出来的）：点行号要选的是「第一个可见列 → 最后一个可见列」。 */
  visible: number[];
  bounds: ReturnType<typeof selectionBounds>;
  sel: CellPos | null;
  editing: { pos: CellPos; value: string } | null;
  textOpen: boolean;
  numeric: boolean[];
  wrap: boolean;
  valueAt: (r: number, c: number) => Cell;
  cellStyle: (c: number) => CSSProperties;
  edit?: GridEdit;
  codec: GridCodec;
  onSel: (p: CellPos, extend?: boolean) => void;
  onCellMenu?: (r: number, c: number, x: number, y: number) => void;
  onRowMenu?: (row: number, x: number, y: number) => void;
  startEdit: (pos: CellPos, fromMouse?: boolean) => void;
  /** 打开某一格的详情（格内「…」按钮）。不传就退回只角标、不提供点击入口。 */
  onOpenDetail?: (r: number, c: number) => void;
  onCellEditor: {
    onChange: (value: string) => void;
    onCommit: () => void;
    onCancel: () => void;
    onCommitMove: (dr: number, dc: number) => void;
    onExpand: () => void;
    onTab: (backwards: boolean) => void;
  };
  boxRef: RefObject<HTMLDivElement | null>;
  rows: Cell[][];
}

export function GridRows(props: GridRowsProps) {
  const latest = useRef(props); latest.current = props;
  const rowAnchor = useRef<number | null>(null);
  // Reused rows keep stable event owners; each event still reads the latest edit and selection state.
  const handlers = useMemo(() => ({
    valueAt: (r: number, c: number) => latest.current.valueAt(r, c),
    cellStyle: (c: number) => latest.current.cellStyle(c),
    onSel: (pos: CellPos, extend?: boolean) => latest.current.onSel(pos, extend),
    startEdit: (pos: CellPos, fromMouse?: boolean) => latest.current.startEdit(pos, fromMouse),
    onCellMenu: (r: number, c: number, x: number, y: number) => latest.current.onCellMenu?.(r, c, x, y),
    onRowMenu: (r: number, x: number, y: number) => latest.current.onRowMenu?.(r, x, y),
    selectRow: (r: number, extend: boolean) => {
      const { visible, order, onSel } = latest.current; if (!visible.length) return;
      if (!extend || rowAnchor.current === null || !order.includes(rowAnchor.current)) rowAnchor.current = r;
      onSel({ r: rowAnchor.current, c: visible[0] }); onSel({ r, c: visible[visible.length - 1] }, true);
    },
    onOpenDetail: (r: number, c: number) => latest.current.onOpenDetail?.(r, c),
    onCellEditor: {
      onChange: (value: string) => latest.current.onCellEditor.onChange(value),
      onCommit: () => latest.current.onCellEditor.onCommit(),
      onCancel: () => latest.current.onCellEditor.onCancel(),
      onCommitMove: (dr: number, dc: number) => latest.current.onCellEditor.onCommitMove(dr, dc),
      onExpand: () => latest.current.onCellEditor.onExpand(),
      onTab: (backwards: boolean) => latest.current.onCellEditor.onTab(backwards),
    },
  }), []);
  // Window offsets and callback identities do not change the contents of retained rows.
  // 依赖数组只写静态可检查的变量（复杂表达式会让 react-hooks 无法验证）。
  const heights = props.layout.heights;
  const hasCellMenu = !!props.onCellMenu;
  const hasRowMenu = !!props.onRowMenu;
  const hasOpenDetail = !!props.onOpenDetail;
  const model = useMemo(() => ({ ...props, ...handlers,
    onCellMenu: props.onCellMenu ? handlers.onCellMenu : undefined,
    onRowMenu: props.onRowMenu ? handlers.onRowMenu : undefined,
    onOpenDetail: props.onOpenDetail ? handlers.onOpenDetail : undefined,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [props.rows, props.order, heights, props.rowH, props.headH, props.total, props.rnW, props.viewport,
    props.visible, props.bounds, props.sel, props.editing, props.textOpen, props.numeric, props.wrap, props.edit,
    props.codec, props.boxRef, props.idPrefix, hasCellMenu, hasRowMenu, hasOpenDetail, handlers]);
  return <>{props.order.slice(props.first, props.last).map((r, j) => {
    const i = props.first + j;
    return <GridRow key={r} r={r} i={i} top={props.headH + props.layout.offsetAt(i)} height={props.layout.heights[r] ?? props.rowH} model={model} selectRow={handlers.selectRow} />;
  })}</>;
}

/** 行号列的状态标记与提示：`removed` = 已写回删除（结果集是执行时快照，行还在这份快照里）。 */
const ROW_STATE_TITLE: Record<string, string> = {
  added: "未写回的新增行",
  deleted: "待删除，写回时执行",
  removed: "已删除并写回；结果集是执行时的快照，重新执行后这行才会消失",
};
const ROW_STATE_MARK: Record<string, string> = { added: "+ ", deleted: "− ", removed: "× " };
const rowStateTitle = (state?: string) => (state ? ROW_STATE_TITLE[state] : undefined);
const rowStateMark = (state?: string) => (state ? (ROW_STATE_MARK[state] ?? "") : "");

const GridRow = memo(function GridRow({ r, i, top, height, model, selectRow }: { r: number; i: number; top: number; height: number; model: GridRowsProps; selectRow: (r: number, extend: boolean) => void }) {
  const { total, rnW, viewport, bounds, wrap, edit } = model;
  const state = edit?.rowState?.(r);
  return (
    <div
      className="dbx-grow"
      style={{ top, height, width: total }}
      data-odd={i % 2 === 1 || undefined}
      data-state={state}
      data-wrap={wrap || undefined}
      role="row"
      aria-rowindex={i + 2}
    >
      <div className="dbx-gc rn" data-row={r} data-range-heading={gridSelectionHeading(bounds, i, "row")} style={{ width: rnW, height: wrap ? height : undefined }}
        role="rowheader" aria-colindex={1} tabIndex={model.sel?.r === r || !model.sel && i === 0 ? 0 : -1}
        aria-label={`第 ${i + 1} 行${rowStateTitle(state) ? ` · ${rowStateTitle(state)}` : ""}`} title={rowStateTitle(state)}
        onMouseDown={event => { if (event.button !== 0) return; event.preventDefault(); event.currentTarget.focus({ preventScroll: true }); selectRow(r, event.shiftKey); }}
        onContextMenu={event => { if (model.onRowMenu) { event.preventDefault(); event.currentTarget.focus({ preventScroll: true }); model.onRowMenu(r, event.clientX, event.clientY); } }}
        onKeyDown={event => {
          if (isImeComposing(event.nativeEvent)) return;
          if (event.key === "ContextMenu" || event.key === "F10" && event.shiftKey) { event.preventDefault(); event.stopPropagation(); const rect = event.currentTarget.getBoundingClientRect(); model.onRowMenu?.(r, rect.left, rect.bottom); }
          else if (event.key === " " || event.key === "Enter") { event.preventDefault(); event.stopPropagation(); selectRow(r, event.shiftKey); }
          else if (event.key === "Escape" || event.key === "ArrowRight") { event.preventDefault(); event.stopPropagation(); model.boxRef.current?.focus({ preventScroll: true }); }
        }}>{rowStateMark(state)}{i + 1}</div>
      {viewport.map(col => <GridCell key={col.column} r={r} i={i} height={height} col={col} model={model} />)}
    </div>
  );
});


interface GridCellProps { r: number; i: number; height: number; col: GridRowsProps["viewport"][number]; model: GridRowsProps; }
const GridCell = memo(function GridCell({ r, i, height, col, model }: GridCellProps) {
  const { column: k, index: vi, width } = col;
  const { bounds, sel, editing, textOpen, numeric, wrap, valueAt, cellStyle, edit, codec,
    onSel, onCellMenu, startEdit, onOpenDetail, onCellEditor, boxRef, idPrefix = "dbx-cell" } = model;

  const v = valueAt(r, k);
  const selected = gridSelectionCell(bounds, i, vi, sel?.r === r && sel?.c === k), isSel = !!selected["data-cell"];
  if (isSel && editing && editing.pos.r === r && editing.pos.c === k && !textOpen) {
    return (
      <GridCellEditor
        key={k}
        id={`${idPrefix}-${r}-${k}`}
        colIndex={vi + 2}
        style={{ ...cellStyle(k), height }}
        value={editing.value}
        changed={edit?.changed.has(`${r}:${k}`) ?? false}
        selected={selected}
        onChange={onCellEditor.onChange}
        onCommit={onCellEditor.onCommit}
        onCancel={onCellEditor.onCancel}
        onCommitMove={onCellEditor.onCommitMove}
        onTab={onCellEditor.onTab}
        onExpand={onCellEditor.onExpand}
      />
    );
  }
  const cls = ["dbx-gc", numeric[k] && "n", v === null && "null", edit?.changed.has(`${r}:${k}`) && "chg"].filter(Boolean).join(" ");
  const valueKind = v === null ? "null" : v === "" ? "empty" : typeof v === "string" && !/\S/.test(v) ? "whitespace" : undefined;
  // 显示不全的格子（长文本 / 多行 / 后端 8K 预览）：右缘给一个「…」按钮。
  // 复刻 PL/SQL Developer 的 cell button —— 从那儿迁过来的用户，习惯就是点这个
  // 小钮看全值；而双击在四家主流工具里都是「编辑」，不能把查看借走。
  const wide = isWideText(v, wrap);
  return (
    <div
      key={k}
      id={`${idPrefix}-${r}-${k}`}
      className={cls}
      style={wrap ? { ...cellStyle(k), height } : cellStyle(k)}
      role="gridcell"
      aria-colindex={vi + 2}
      data-frozen={col.frozen || undefined}
      data-value-kind={valueKind}
      aria-label={valueKind === "null" ? "NULL，数据库空值" : valueKind === "empty" ? "空字符串，0 字符" : valueKind === "whitespace" ? `仅空白字符，${String(v).length} 字符` : undefined}
      // tooltip 惰性算：一帧上千次 `fitsCell`/解码会把横向滚动拖出空白，而只有指针停在这
      // 一格上才需要这段文案。enter 时每次重算并覆盖，列宽变了也不会留下旧值。
      onMouseEnter={e => { e.currentTarget.title = codec.title(v, k, width) ?? ""; }}
      {...selected}
      onMouseDown={e => { if (e.button !== 0) return; e.preventDefault(); boxRef.current?.focus({ preventScroll: true }); onSel({ r, c: k }, e.shiftKey); }}
      onDoubleClick={() => startEdit({ r, c: k }, true)}
      onContextMenu={e => { if (onCellMenu) { e.preventDefault(); boxRef.current?.focus({ preventScroll: true }); onCellMenu(r, k, e.clientX, e.clientY); } }}
    >
      {(valueKind === "empty" || valueKind === "whitespace") && <span className="dbx-value-placeholder" data-placeholder={valueKind === "empty" ? "空字符串" : "空白"} aria-hidden="true" />}
      {codec.text(v, k, CELL_TEXT_MAX)}
      {wide && !onOpenDetail && <span className="dbx-lob-mark" aria-hidden="true" />}
      {wide && onOpenDetail && (
        <button
          type="button"
          tabIndex={-1}
          className="dbx-cell-more"
          aria-label="查看完整内容"
          title="查看完整内容（这一格在网格里显示不全）"
          // 选区交给这里自己设：stopPropagation 之后外层的 onMouseDown 收不到。
          onMouseDown={e => { e.preventDefault(); e.stopPropagation(); onSel({ r, c: k }); }}
          onClick={e => { e.stopPropagation(); onOpenDetail(r, k); }}
          onDoubleClick={e => e.stopPropagation()}
        >…</button>
      )}
    </div>
  );

}, (previous, next) => {
  const a = previous.model, b = next.model, x = previous.col, y = next.col;
  // Changing the virtual column window does not change retained cells, their values or geometry.
  return previous.r === next.r && previous.i === next.i && previous.height === next.height &&
    x.column === y.column && x.index === y.index && x.width === y.width && x.left === y.left && x.sticky === y.sticky && x.frozen === y.frozen &&
    a.rows === b.rows && a.edit === b.edit && a.codec === b.codec && a.bounds === b.bounds && a.sel === b.sel &&
    a.editing === b.editing && a.textOpen === b.textOpen && a.wrap === b.wrap && a.numeric[x.column] === b.numeric[y.column] &&
    a.idPrefix === b.idPrefix && a.boxRef === b.boxRef && !!a.onCellMenu === !!b.onCellMenu && !!a.onOpenDetail === !!b.onOpenDetail;
});
