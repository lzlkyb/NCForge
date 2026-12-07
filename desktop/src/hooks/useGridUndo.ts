import { useLayoutEffect, useState } from "react";
import { sameCell } from "../lib/db";
import { sameRowDrafts, type RowDraftSnapshot } from "../lib/gridRowHistory";
import type { Cell } from "../lib/dbApi";
import type { GridEdit } from "../components/db/gridEdit";

type EditCell = { row: number; col: number; value: Cell };
type CellOperation = { kind: "cells"; before: EditCell[]; after: EditCell[]; identities: unknown[] };
type RowOperation = { kind: "rows"; before: RowDraftSnapshot; after: RowDraftSnapshot; scope: unknown };
type Operation = CellOperation | RowOperation;
type PendingRow = { before: RowDraftSnapshot; scope: unknown };
interface History { past: Operation[]; future: Operation[]; pending?: PendingRow }

/** Local history uses identity and value guards; it never sends SQL or rolls back a transaction. */
export function useGridUndo(source: GridEdit | undefined, rows: Cell[][]) {
  const [history, setHistory] = useState<History>({ past: [], future: [] });
  const valueAt = (r: number, c: number) => source?.changed.has(r + ":" + c) ? source.changed.get(r + ":" + c)! : rows[r]?.[c] ?? null;
  const identity = (r: number) => source?.rowIdentity?.(r) ?? rows[r];
  const current = (op: Operation, side: "before" | "after" = "after") => {
    if (op.kind === "rows") return !!source?.rowHistory?.enabled && source.rowHistory.scope === op.scope
      && sameRowDrafts(source.rowHistory.snapshot, op[side]);
    return !!source?.onEditMany && op[side].every((cell, i) => identity(cell.row) === op.identities[i]
      && source.canEdit(cell.col, cell.row) && sameCell(valueAt(cell.row, cell.col), cell.value));
  };
  const append = (op: Operation) => setHistory(h => ({ past: [...(h.past.length && current(h.past[h.past.length - 1]) ? h.past : []).slice(-49), op], future: [] }));
  const record = (cells: EditCell[]) => {
    // Repeated SQL projections share a source field, so history includes every affected twin.
    const applied = cells.flatMap(cell => [cell.col, ...(source?.relatedColumns?.(cell.col) ?? [])].map(col => ({ ...cell, col })));
    const unique = [...new Map(applied.map(cell => [cell.row + ":" + cell.col, cell])).values()];
    const after = unique.filter(cell => !sameCell(valueAt(cell.row, cell.col), cell.value));
    if (after.length) append({ kind: "cells", after, before: after.map(cell => ({ ...cell, value: valueAt(cell.row, cell.col) })), identities: after.map(cell => identity(cell.row)) });
  };
  const mutateRows = (fn: () => void) => {
    if (source?.rowHistory && !source.rowHistory.enabled) return;
    const row = source?.rowHistory;
    if (row) setHistory(h => ({ past: h.past.length && current(h.past[h.past.length - 1]) ? h.past : [], future: [], pending: { before: row.snapshot, scope: row.scope } }));
    fn();
  };
  const rowHistory = source?.rowHistory;
  useLayoutEffect(() => {
    const pending = history.pending;
    if (!pending) return;
    const op: RowOperation | undefined = rowHistory && rowHistory.scope === pending.scope && !sameRowDrafts(pending.before, rowHistory.snapshot)
      ? { kind: "rows", ...pending, after: rowHistory.snapshot } : undefined;
    setHistory(h => ({ past: op ? [...h.past.slice(-49), op] : h.past, future: [] }));
  }, [history.pending, rowHistory]);
  const last = history.past[history.past.length - 1], next = history.future[history.future.length - 1];
  const canUndo = !!last && current(last), canRedo = !!next && current(next, "before");
  const apply = (op: Operation, side: "before" | "after") => {
    if (op.kind === "rows") source!.rowHistory!.restore(op[side]);
    else source!.onEditMany!(op[side]);
  };
  const undo = () => { if (canUndo) { apply(last, "before"); setHistory(h => ({ past: h.past.slice(0, -1), future: [...h.future, last] })); } };
  const redo = () => { if (canRedo) { apply(next, "after"); setHistory(h => ({ past: [...h.past, next], future: h.future.slice(0, -1) })); } };
  const edit: GridEdit | undefined = source && {
    ...source,
    onEdit: (row, col, value) => { record([{ row, col, value }]); source.onEdit(row, col, value); },
    onEditMany: source.onEditMany && (cells => { record(cells); source.onEditMany!(cells); }),
    onResetCell: source.onResetCell && ((row, col) => {
      if (!source.canEdit(col, row)) return;
      const cells = [{ row, col, value: source.isDraftRow?.(row) ? null : rows[row][col] }];
      if (source.onEditMany) { record(cells); source.onEditMany(cells); } else source.onResetCell!(row, col);
    }),
    onAddRow: source.onAddRow && (() => mutateRows(source.onAddRow!)),
    onCloneRow: source.onCloneRow && (row => mutateRows(() => source.onCloneRow!(row))),
    onDeleteRow: source.onDeleteRow && (row => mutateRows(() => source.onDeleteRow!(row))),
    onRestoreRow: source.onRestoreRow && (row => mutateRows(() => source.onRestoreRow!(row))),
    onRowsAction: (targets, action) => mutateRows(() => {
      const fn = action === "delete" ? source.onDeleteRow : source.onRestoreRow;
      // Descending indices keep later draft rows stable while removing multiple additions.
      [...targets].sort((a, b) => b - a).forEach(row => fn?.(row));
    }),
  };
  return { edit, undo, canUndo, redo, canRedo };
}
