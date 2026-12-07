import type { ContextMenuItem } from "../components/workspace/ContextMenu";
import type { GridEdit } from "../components/db/gridEdit";
import type { TransferFrame } from "./resultTransferContext";
import { quickCopyTransfer } from "./resultTransferQuick";

/** All row actions receive explicit displayed row indices; deletion only stages drafts. */
export function rowMenuItems(frame: TransferFrame, targets: number[], edit?: GridEdit, copyAs?: (frame: TransferFrame) => void): ContextMenuItem[] {
  const target = { ...frame, order: targets, selection: null };
  const mutable = edit?.rowHistory?.enabled !== false;
  const deleted = targets.filter(r => edit?.rowState?.(r) === "deleted");
  const added = targets.filter(r => edit?.isDraftRow?.(r));
  const normal = targets.filter(r => !edit?.rowState?.(r));
  const apply = (rows: number[], action: "delete" | "restore") => {
    if (!mutable) return;
    if (edit?.onRowsAction) edit.onRowsAction(rows, action);
    else [...rows].sort((a, b) => b - a).forEach(r => (action === "delete" ? edit?.onDeleteRow : edit?.onRestoreRow)?.(r));
  };
  return [
    { label: `复制行（${targets.length} 行）`, icon: "copy", onSelect: () => void quickCopyTransfer(target, "tsv", false, edit?.changed) },
    ...(copyAs ? [{ label: "复制行为…", onSelect: () => copyAs(target) }] : []),
    ...(edit?.onCloneRow && targets.length === 1 && edit.rowState?.(targets[0]) !== "removed" ? [{ label: "复制为新增行", hint: "主键列留空", disabled: !mutable, onSelect: () => edit.onCloneRow!(targets[0]) }] : []),
    ...(edit?.onAddRow ? [{ label: "新增行", separator: true, disabled: !mutable, onSelect: edit.onAddRow }] : []),
    ...(edit?.onDeleteRow && normal.length ? [{ label: `删除选中 ${normal.length} 行（仅标记）`, icon: "trash" as const, danger: true, disabled: !mutable, onSelect: () => apply(normal, "delete") }] : []),
    ...(edit?.onRestoreRow && deleted.length ? [{ label: `取消删除（${deleted.length} 行）`, onSelect: () => apply(deleted, "restore"), disabled: !mutable }] : []),
    ...(edit?.onRestoreRow && added.length ? [{ label: `撤销新增（${added.length} 行）`, onSelect: () => apply(added, "restore"), disabled: !mutable }] : []),
    ...(edit?.onEditMany ? rowResetItem(frame, targets, edit) : []),
    ...(targets.some(r => edit?.rowState?.(r) === "removed") ? [{ label: "已写回删除的行不可恢复；请重新查询", disabled: true, onSelect: () => undefined }] : []),
    ...(!mutable ? [{ label: "正在写回，暂不能修改行草稿", disabled: true, onSelect: () => undefined }] : []),
  ];
}

function rowResetItem(frame: TransferFrame, targets: number[], edit: GridEdit): ContextMenuItem[] {
  const changes = targets.flatMap(row => frame.data.columns.flatMap((_, col) => edit.changed.has(`${row}:${col}`) ? [col] : [])
    .map(col => ({ row, col, value: frame.data.rows[row][col] })));
  return changes.length ? [{ label: `恢复选中行的单元格改动（${changes.length} 格）`,
    disabled: changes.some(p => !edit.canEdit(p.col, p.row)), onSelect: () => {
      if (changes.every(p => edit.canEdit(p.col, p.row))) edit.onEditMany!(changes);
    } }] : [];
}
