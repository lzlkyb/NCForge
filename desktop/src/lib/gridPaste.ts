import type { Cell } from "./dbApi";

/**
 * 把剪贴板文本解析成二维单元格（从 Excel / 文本编辑器粘进来的那一块）。
 *
 * 口径与 Excel 的复制格式一致：格子之间是 `\t`，行之间是换行；字段被 `"` 包住时，
 * 里面的 `\t`、换行都是值的一部分，`""` 表示一个字面双引号。Excel 复制含换行的
 * 单元格时就是这个形态，所以不能简单按 `\t`/`\n` 切。
 *
 * 空字段给 `null` 而不是空串：Oracle 里空串就是 NULL，网格显示与写回 SQL 都按
 * NULL 走（与 `commitEdit` 的既有口径一致）。
 */
export function parseClipboardGrid(text: string): Cell[][] {
  const src = text.replace(/\r\n?/g, "\n");
  if (!src) return [];
  const rows: Cell[][] = [];
  let row: Cell[] = [];
  let field = "";
  let quoted = false;
  let fieldStart = true;
  const endField = () => { row.push(field === "" ? null : field); field = ""; fieldStart = true; };
  const endRow = () => { endField(); rows.push(row); row = []; };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch !== '"') { field += ch; continue; }
      if (src[i + 1] === '"') { field += '"'; i++; continue; }
      quoted = false;
      continue;
    }
    if (ch === '"' && fieldStart) { quoted = true; fieldStart = false; continue; }
    if (ch === "\t") { endField(); continue; }
    if (ch === "\n") { endRow(); continue; }
    field += ch;
    fieldStart = false;
  }
  endRow();
  // Excel 复制整块时常带一个尾部换行，那不是用户想粘的一整行空值。
  const last = rows[rows.length - 1];
  if (rows.length > 1 && last.length === 1 && last[0] === null) rows.pop();
  return rows;
}

export type PasteCell = { row: number; col: number; value: Cell };
export type GridPastePlan = {
  total: number;
  cells: PasteCell[];
  blocked: { row: number; col: number; reason: string }[];
};

/** Plan every source coordinate before applying anything; blocked cells never shift later values. */
export function planGridPaste(
  grid: Cell[][],
  start: { r: number; c: number },
  bounds: { rowStart: number; rowEnd: number; colStart: number; colEnd: number } | null,
  order: number[], visible: number[],
  canEdit: (col: number, row: number) => boolean,
  blockedReason?: (col: number, row: number) => string | undefined,
  valueIssue?: (col: number, value: Cell) => string | undefined,
): GridPastePlan {
  const plan: GridPastePlan = { total: 0, cells: [], blocked: [] };
  const add = (ri: number, ci: number, value: Cell) => {
    plan.total++;
    const row = order[ri], col = visible[ci];
    const reason = row === undefined || col === undefined ? "超出已加载的行或可见列"
      : !canEdit(col, row) ? blockedReason?.(col, row) || "此单元格不可编辑" : valueIssue?.(col, value);
    if (reason) plan.blocked.push({ row: ri + 1, col: ci + 1, reason });
    else plan.cells.push({ row, col, value });
  };
  if (grid.length === 1 && grid[0].length === 1 && bounds) {
    for (let r = bounds.rowStart; r <= bounds.rowEnd; r++) {
      for (let c = bounds.colStart; c <= bounds.colEnd; c++) add(r, c, grid[0][0]);
    }
  } else {
    const ri = order.indexOf(start.r), ci = visible.indexOf(start.c);
    grid.forEach((line, r) => line.forEach((value, c) => add(ri < 0 ? -1 : ri + r, ci < 0 ? -1 : ci + c, value)));
  }
  return plan;
}
