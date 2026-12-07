import type { Cell, ColumnMeta } from "./dbApi";
import { isLobPreview } from "./db";
import { toast } from "../components/ui/toast";

/** Both grids clone current values, but never duplicate keys or persist truncated previews. */
export function cloneDraftValues(row: Cell[], excluded: ReadonlySet<number>, columns?: ColumnMeta[]): Map<number, Cell> {
  const values = new Map<number, Cell>(), skipped: string[] = [];
  row.forEach((value, col) => {
    if (excluded.has(col) || value === null) return;
    if (isLobPreview(value)) { skipped.push(columns?.[col]?.name ?? String(col + 1)); return; }
    values.set(col, value);
  });
  if (skipped.length) toast(`复制行时跳过了大文本列 ${skipped.join("、")}：网格里只有前 8K，请重新填写或改用 SQL`, "warning", { key: "db-clone" });
  return values;
}
