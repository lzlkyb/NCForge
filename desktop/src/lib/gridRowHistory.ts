import type { DraftRow } from "./tableRows";
import { sameCell } from "./db";

export interface RowDraftSnapshot { drafts: DraftRow[]; deleted: number[] }
export interface GridRowHistory {
  snapshot: RowDraftSnapshot; scope: unknown; enabled: boolean;
  restore: (snapshot: RowDraftSnapshot) => void;
}

/** Compare values, because undoing a cell rebuilds its draft Map without changing meaning. */
export function sameRowDrafts(a: RowDraftSnapshot, b: RowDraftSnapshot): boolean {
  return a.deleted.length === b.deleted.length && a.deleted.every((r, i) => b.deleted[i] === r)
    && a.drafts.length === b.drafts.length && a.drafts.every((row, i) => {
      const other = b.drafts[i];
      return row.id === other.id && row.values.size === other.values.size
        && [...row.values].every(([col, value]) => other.values.has(col) && sameCell(value, other.values.get(col)!));
    });
}
