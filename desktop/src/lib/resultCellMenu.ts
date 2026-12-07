import type { ContextMenuItem } from "../components/workspace/ContextMenu";
import type { Cell, ColumnMeta } from "./dbApi";
import type { GridEdit } from "../components/db/gridEdit";
import { selectionBounds } from "./gridViewport";
import { quickCopyTransfer } from "./resultTransferQuick";
import { columnMetadataItems, copyUniqueValues } from "./resultMenuActions";
import { cellBrief, type ValueFilter } from "./resultView";
import { rowActionItems } from "./dbRowActions";
import type { ResultFilterMatch } from "./dbResultFollowup";
import { selectionIndices, type TransferFrame } from "./resultTransferContext";

export interface CellMenuDeps {
  r: number; c: number; frame: TransferFrame;
  bounds: { rowStart: number; rowEnd: number; colStart: number; colEnd: number } | null;
  order: number[]; visible: number[]; rows: Cell[][]; columns: ColumnMeta[]; edit?: GridEdit;
  valueAt: (r: number, c: number) => Cell;
  requery?: (match: ResultFilterMatch) => void;
  select: (p: { r: number; c: number }, extend?: boolean) => void;
  setDetail: (detail: boolean) => void;
  setValueFilter: (value: (ValueFilter & { original?: Cell }) | null) => void;
  onFocusCell: () => void;
  onEditCell?: () => void; onPaste?: () => void; onCopyAs?: (frame: TransferFrame) => void;
  onFill?: () => void; undo?: () => void; canUndo?: boolean; blockedHint?: string;
}

/** Bind actions to the clicked cell or retained selection, never an implicit whole column. */
export function cellMenuItems(d: CellMenuDeps): ContextMenuItem[] {
  const { r, c, frame, bounds, order, visible, rows, columns, edit } = d;
  const cell = { ...frame, selection: { anchor: { r, c }, end: { r, c } } };
  const ri = order.indexOf(r), ci = visible.indexOf(c);
  const inside = !!bounds && ri >= bounds.rowStart && ri <= bounds.rowEnd && ci >= bounds.colStart && ci <= bounds.colEnd;
  const target = inside ? frame : cell;
  const area = selectionBounds(order, visible, target.selection)!;
  if (!inside) d.onFocusCell();
  const cells = order.slice(area.rowStart, area.rowEnd + 1).flatMap(row =>
    visible.slice(area.colStart, area.colEnd + 1).map(col => ({ row, col })));
  const blocked = cells.filter(p => !edit?.canEdit(p.col, p.row));
  const reason = blocked.length ? edit?.blockedReason?.(blocked[0].col, blocked[0].row) || d.blockedHint || "只读或定位列不可修改" : "";
  const selectedColumns = selectionIndices(target);
  const oneColumn = selectedColumns.length === 1;
  const name = columns[c].name;
  const description = frame.labels[c] !== name ? frame.labels[c] : undefined;
  const changed = cells.filter(p => edit?.changed.has(`${p.row}:${p.col}`) || edit?.isDraftRow?.(p.row) && d.valueAt(p.row, p.col) !== null);
  const pasteBlocked = !edit || edit.rowHistory?.enabled === false;
  return [
    { label: cells.length > 1 ? `复制 ${cells.length} 个单元格` : "复制", icon: "copy", hint: "Ctrl+C", onSelect: () => void quickCopyTransfer(target, "tsv", false, edit?.changed) },
    { label: "带列名复制", onSelect: () => void quickCopyTransfer(target, "tsv", false, edit?.changed, { header: true }) },
    ...(d.onCopyAs ? [{ label: "复制为…", onSelect: () => d.onCopyAs!(target) }] : []),
    ...(d.onPaste ? [{ label: pasteBlocked ? `粘贴（${edit ? "正在写回" : "当前结果只读"}）` : "粘贴", hint: "Ctrl+V", disabled: pasteBlocked, onSelect: d.onPaste }] : []),
    ...(d.onEditCell ? [{ label: edit?.canEdit(c, r) ? "编辑单元格" : `编辑单元格（${edit?.blockedReason?.(c, r) || d.blockedHint || "只读"}）`, separator: true, hint: "F2 / Enter", disabled: !edit?.canEdit(c, r), onSelect: d.onEditCell }] : []),
    { label: "查看完整值", icon: "eye", hint: "F4", onSelect: () => { d.select({ r, c }); d.setDetail(true); } },
    ...(edit ? [{ label: blocked.length ? `设为 NULL（${cells.length - blocked.length}/${cells.length} 格可改；${reason}）` : `设为 NULL（${cells.length} 格）`,
      disabled: !!blocked.length || cells.length > 1 && !edit.onEditMany,
      onSelect: () => { if (blocked.length) return; const changes = cells.map(p => ({ ...p, value: null }));
        if (edit.onEditMany) edit.onEditMany(changes); else edit.onEdit(r, c, null); } }] : []),
    ...(d.onFill && edit?.onEditMany ? [{ label: "填充选区…", onSelect: d.onFill }] : []),
    { label: (() => { const v = rows[r]?.[c] ?? null; return v === null ? "只看这一列为空（已加载行）" : `只看「${cellBrief(v)}」（已加载行）`; })(),
      icon: "filter", separator: true, onSelect: () => { const v = rows[r]?.[c] ?? null; d.setValueFilter({ col: c, original: v, value: v === null ? null : String(v) }); } },
    ...(d.requery && rows[r]?.[c] !== undefined && !edit?.isDraftRow?.(r) ? [{ label: "按此值重新查询", icon: "database" as const, onSelect: () => d.requery!({ column: c, value: rows[r][c] }) }] : []),
    ...(d.undo ? [{ label: "撤销上次本地操作", hint: "Ctrl+Z", disabled: !d.canUndo, separator: true, onSelect: d.undo }] : []),
    ...(edit?.onResetCell && (edit.changed.has(`${r}:${c}`) || edit.isDraftRow?.(r) && d.valueAt(r, c) !== null) ? [{ label: edit.isDraftRow?.(r) ? "清空本格草稿（使用数据库默认值）" : "恢复本格数据库原值", onSelect: () => edit.onResetCell!(r, c) }] : []),
    ...(edit?.onEditMany && cells.length > 1 && changed.length ? [{ label: `恢复选区原值（${changed.length} 格）`, disabled: changed.some(p => !edit.canEdit(p.col, p.row)),
      onSelect: () => { if (changed.every(p => edit.canEdit(p.col, p.row))) edit.onEditMany!(changed.map(p => ({ ...p, value: edit.isDraftRow?.(p.row) ? null : rows[p.row][p.col] }))); } }] : []),
    { label: edit?.isDraftRow?.(r) ? "复制数据库原值（新增行尚无原值）" : "复制数据库原值（查询时快照）", disabled: edit?.isDraftRow?.(r), separator: true, onSelect: () => { if (!edit?.isDraftRow?.(r)) void quickCopyTransfer(cell, "tsv", true, undefined, { original: true }); } },
    ...columnMetadataItems(name, description),
    { label: oneColumn ? "复制唯一值（选区）" : "复制唯一值（需选择单列）", disabled: !oneColumn,
      onSelect: () => { if (oneColumn) void copyUniqueValues(target, selectedColumns[0], d.valueAt, edit?.changed); } },
    { label: oneColumn ? "复制为 IN 条件（选区）" : "复制为 IN 条件（需选择单列）", disabled: !oneColumn,
      onSelect: () => { if (oneColumn) void quickCopyTransfer(target, "where", false, edit?.changed); } },
    ...(edit?.onCloneRow ? [{ label: "复制此行（新增）", icon: "copy" as const, hint: "主键列留空", onSelect: () => edit.onCloneRow!(r) }] : []),
    ...rowActionItems(edit, r),
  ];
}
