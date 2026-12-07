import { useLayoutEffect, useRef, type RefObject } from "react";
import type { ResultGridApi, GridEdit } from "../components/db/gridEdit";
import type { ResultTransferApi } from "../components/db/ResultTransfer";
import { binaryColumn, decodeCell } from "../lib/cellCodec";
import { cellMenuItems } from "../lib/resultCellMenu";
import { headMenuItems } from "../lib/resultHeadMenu";
import { rowMenuItems } from "../lib/resultRowMenu";
import { copyUniqueValues } from "../lib/resultMenuActions";
import { quickCopyTransfer } from "../lib/resultTransferQuick";
import { selectionBounds } from "../lib/gridViewport";
import type { GridLayout, Selection } from "../lib/dbResultTools";
import type { Cell } from "../lib/dbApi";
import type { ContextMenuItem } from "../components/workspace/ContextMenu";
import type { TransferFrame } from "../lib/resultTransferContext";
import type { ResultFilterMatch } from "../lib/dbResultFollowup";
import type { SortState, ValueFilter } from "../lib/resultView";
import type { useResultTableUi } from "./useResultTableUi";
import { toast } from "../components/ui/toast";

interface Options {
  frame: TransferFrame; edit?: GridEdit; valueAt: (r: number, c: number) => Cell; blockedHint?: string;
  ui: ReturnType<typeof useResultTableUi>; layout: GridLayout; setLayout: (layout: GridLayout) => void;
  gridApi: RefObject<ResultGridApi | null>; transferApi: RefObject<ResultTransferApi | null>;
  select: (p: { r: number; c: number }, extend?: boolean) => void;
  setSort: (sort: SortState) => void; fitOne: (col: number) => void; fitAll: () => void;
  valueFilter: ValueFilter | null; setValueFilter: (filter: (ValueFilter & { original?: Cell }) | null) => void;
  requery?: (match: ResultFilterMatch) => void; onServerSort?: (col: number, dir: "asc" | "desc") => void;
  undo: () => void; canUndo: boolean;
}
const selectionKey = (s: Selection | null) => s ? `${s.anchor.r}:${s.anchor.c}-${s.end.r}:${s.end.c}` : "";

/** Menus and delayed clipboard reads expire when their data, selection or edit state changes. */
export function useResultMenus(d: Options) {
  const { frame, edit, ui, layout, setLayout, select, valueAt } = d;
  const { data: { rows, columns }, order, visible, selection } = frame;
  const token = { rows, columns, order, visible, selection: selectionKey(selection), changed: edit?.changed, editable: !!edit,
    rowState: edit?.rowHistory?.snapshot, rowScope: edit?.rowHistory?.scope, rowEnabled: edit?.rowHistory?.enabled,
    source: JSON.stringify([frame.source.connId, frame.source.resultId, frame.source.schema, frame.source.connectionKey, frame.source.sql]) };
  const latest = useRef(token); latest.current = token;
  const opened = useRef<typeof token | null>(null);
  const { setColumnFilter, setKeyDetail } = ui;
  useLayoutEffect(() => { setColumnFilter(null); setKeyDetail(null); }, [rows, columns, token.source, setColumnFilter, setKeyDetail]);
  const valid = (expected: typeof token) => Object.keys(expected).every(k => expected[k as keyof typeof token] === latest.current[k as keyof typeof token]);
  useLayoutEffect(() => { if (ui.menu && opened.current && !valid(opened.current)) ui.setMenu(null); });
  const open = (items: ContextMenuItem[], x: number, y: number, expectedSelection = selection) => {
    const expected = { ...token, selection: selectionKey(expectedSelection) }; opened.current = expected;
    ui.setMenu({ x, y, items: items.map(item => ({ ...item, onSelect: () => { if (valid(expected)) item.onSelect(); } })) });
  };
  const copyAs = (target: TransferFrame) => d.transferApi.current?.copyAs(target);
  const cellMenu = (r: number, c: number, x: number, y: number) => {
    const bounds = selectionBounds(order, visible, selection), ri = order.indexOf(r), ci = visible.indexOf(c);
    const inside = bounds && ri >= bounds.rowStart && ri <= bounds.rowEnd && ci >= bounds.colStart && ci <= bounds.colEnd;
    const expected = { ...token, selection: selectionKey(inside ? selection : { anchor: { r, c }, end: { r, c } }) };
    const paste = async () => {
      try {
        if (!navigator.clipboard?.readText) throw new Error("unavailable");
        const text = await navigator.clipboard.readText();
        if (!valid(expected)) { toast("结果或选区已变化，请重新选择粘贴位置", "info"); return; }
        if (!text || !d.gridApi.current?.pasteText?.(text)) toast("此位置不能粘贴，请选择可编辑单元格后按 Ctrl+V", "info");
      } catch { toast("无法读取剪贴板，请回到网格按 Ctrl+V 粘贴", "warning", { key: "db-paste" }); }
    };
    open(cellMenuItems({ r, c, frame, bounds, order, visible, rows, columns, edit, valueAt, requery: d.requery,
      select, setDetail: ui.setDetail, setValueFilter: d.setValueFilter, onFocusCell: () => select({ r, c }),
      onEditCell: () => d.gridApi.current?.editCell?.({ r, c }), onPaste: () => void paste(), onCopyAs: copyAs,
      onFill: () => ui.setFillOpen(true), undo: d.undo, canUndo: d.canUndo, blockedHint: d.blockedHint,
    }), x, y, inside ? selection : { anchor: { r, c }, end: { r, c } });
  };
  const rowMenu = (r: number, x: number, y: number) => {
    const bounds = selectionBounds(order, visible, selection), ri = order.indexOf(r);
    const inside = bounds && ri >= bounds.rowStart && ri <= bounds.rowEnd && bounds.colStart === 0 && bounds.colEnd === visible.length - 1;
    const targets = inside ? order.slice(bounds.rowStart, bounds.rowEnd + 1) : [r];
    const next = { anchor: { r: targets[0], c: visible[0] }, end: { r: targets[targets.length - 1], c: visible[visible.length - 1] } };
    select(next.anchor); select(next.end, true);
    open(rowMenuItems(frame, targets, edit, copyAs), x, y, next);
  };
  const headMenu = (c: number, x: number, y: number) => {
    const name = columns[c].name, decoded = layout.decoded.includes(name);
    const columnFrame = { ...frame, visible: [c], selection: null };
    const toggle = (key: "frozen" | "hidden") => setLayout({ ...layout, [key]: layout[key].includes(name) ? layout[key].filter(n => n !== name) : [...layout[key], name] });
    const actions: ContextMenuItem[] = [
      { label: `复制本列数据（已加载 ${order.length} 行）`, disabled: !order.length, onSelect: () => void quickCopyTransfer(columnFrame, "tsv", false, edit?.changed) },
      { label: `复制为…（本列已加载 ${order.length} 行）`, disabled: !order.length, onSelect: () => copyAs(columnFrame) },
      { label: "复制唯一值（本列已加载行）", disabled: !order.length, onSelect: () => void copyUniqueValues(columnFrame, c, valueAt, edit?.changed) },
      { label: "复制为 IN 条件（本列已加载行）", disabled: !order.length, onSelect: () => void quickCopyTransfer(columnFrame, "where", false, edit?.changed) },
      { label: "筛选此列…", separator: true, onSelect: () => ui.setColumnFilter(c) },
      ...(d.valueFilter?.col === c ? [{ label: "清除此列筛选", onSelect: () => d.setValueFilter(null) }] : []),
      { label: "选择本列", disabled: !order.length, onSelect: () => { if (order.length) { select({ r: order[0], c }); select({ r: order[order.length - 1], c }, true); d.gridApi.current?.focusActive(); } } },
      { label: layout.frozen.includes(name) ? "取消固定本列" : "固定本列", onSelect: () => toggle("frozen") },
      { label: visible.length <= 1 ? "隐藏本列（至少保留一列）" : "隐藏本列", disabled: visible.length <= 1, onSelect: () => { if (visible.length > 1) toggle("hidden"); } },
      { label: "管理列…", onSelect: () => ui.setColumnOpen(true) },
      { label: "列信息 / 约束…", onSelect: () => ui.setKeyDetail(c) },
    ];
    open(headMenuItems({ col: c, columns, description: frame.labels[c] !== name ? frame.labels[c] : undefined, actions,
      binaryMode: layout.raw?.includes(name) ? "raw" : decoded ? "text" : "auto", decoded, decodable: rows.slice(0, 50).some(row => decodeCell(row[c], { auto: true })),
      onServerSort: d.onServerSort, setSort: d.setSort, fitOne: d.fitOne, fitAll: d.fitAll,
      setBinaryMode: mode => setLayout({ ...layout, decoded: [...layout.decoded.filter(n => n !== name), ...(mode === "text" ? [name] : [])], raw: [...(layout.raw ?? []).filter(n => n !== name), ...(mode === "raw" ? [name] : [])] }),
      toggleDecode: () => { if (!binaryColumn(columns[c].type)) setLayout({ ...layout, decoded: decoded ? layout.decoded.filter(n => n !== name) : [...layout.decoded, name] }); },
    }), x, y);
  };
  return { cellMenu, rowMenu, headMenu };
}
