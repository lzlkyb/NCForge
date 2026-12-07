import { useMemo, useRef } from "react";
import type { Cell } from "../lib/dbApi";

/** Preserve source row identity across append even when previously written values are overlaid. */
export function useResultSetBaseline(rows: Cell[][], applied: Map<string, Cell>) {
  const baselineCache = useRef<{ source: Cell[][]; values: Cell[][] }>({ source: [], values: [] });
  const baseline = useMemo(() => {
    const previous = baselineCache.current;
    const values = !applied.size ? rows : rows.map((row, r) => {
      const next = row.map((cell, c) => applied.has(r + ":" + c) ? applied.get(r + ":" + c)! : cell);
      // Appending a page must retain edited row identities as well as untouched ones.
      const old = previous.values[r];
      return previous.source[r] === row && old?.length === next.length && next.every((cell, c) => old[c] === cell) ? old : next;
    });
    baselineCache.current = { source: rows, values };
    return values;
  }, [rows, applied]);
  return baseline;
}
