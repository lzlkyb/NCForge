import { useCallback, useState } from "react";
import { parseClipboardGrid, planGridPaste, type GridPastePlan } from "../lib/gridPaste";
import type { Cell } from "../lib/dbApi";
import type { ColumnMeta } from "../lib/dbApi";
import { gridCellIssue } from "../lib/gridCellValidation";
import type { CellPos, GridEdit } from "../components/db/gridEdit";

/** Typing edits only the active cell. Bulk paste is planned before any mutation. */
export function useGridTyping({ sel, edit, bounds, rows, columns, order, visible, beginEdit, startEdit }: {
  sel: CellPos | null; edit?: GridEdit; rows: Cell[][];
  columns: ColumnMeta[];
  bounds: Parameters<typeof planGridPaste>[2]; order: number[]; visible: number[];
  beginEdit: (pos: CellPos, seed?: string) => boolean;
  startEdit: (pos: CellPos) => void;
}) {
  const [pending, setPending] = useState<{ plan: GridPastePlan; rows: Cell[][]; order: number[]; visible: number[] } | null>(null);
  const typeInto = useCallback((ch: string) => {
    if (sel && edit?.canEdit(sel.c, sel.r)) beginEdit(sel, ch);
  }, [sel, edit, beginEdit]);
  const openTextEditor = useCallback(() => {
    if (!sel) return;
    if (!beginEdit(sel)) { startEdit(sel); return; }
    return true;
  }, [sel, beginEdit, startEdit]);
  const paste = useCallback((text: string) => {
    if (!edit?.onEditMany || !sel) return false;
    const plan = planGridPaste(parseClipboardGrid(text), sel, bounds, order, visible, edit.canEdit, edit.blockedReason, (c, value) => gridCellIssue(columns[c], value));
    if (plan.blocked.length) setPending({ plan, rows, order, visible });
    else if (plan.cells.length) edit.onEditMany(plan.cells);
    return true;
  }, [edit, sel, bounds, rows, columns, order, visible]);
  const pasteStale = !!pending && (pending.rows !== rows || pending.order !== order || pending.visible !== visible ||
    !edit?.onEditMany || pending.plan.cells.some(cell => !edit.canEdit(cell.col, cell.row)));
  const applyPaste = () => {
    if (!pending || pasteStale) return;
    edit?.onEditMany?.(pending.plan.cells);
    setPending(null);
  };
  return { typeInto, openTextEditor, paste, pastePlan: pending?.plan, pasteStale, applyPaste, cancelPaste: () => setPending(null) };
}
