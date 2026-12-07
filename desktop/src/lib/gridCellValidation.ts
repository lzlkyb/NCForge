import type { Cell, ColumnMeta } from "./dbApi";

/** Check the formats understood by bindRowValue without converting precise Oracle numbers to JS numbers. */
export function gridCellIssue(column: ColumnMeta | undefined, value: Cell): string | undefined {
  if (!column || value === null) return;
  const text = String(value).trim();
  if (/^(NUMBER|INTEGER|FLOAT|DECIMAL|DOUBLE)/i.test(column.type)) {
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return "数字格式不正确，请输入数字或留空为 NULL";
  }
  if (/^(DATE|TIMESTAMP)/i.test(column.type)) {
    const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?)?$/.exec(text);
    if (!match) return "日期格式应为 YYYY-MM-DD 或 YYYY-MM-DD HH:mm:ss";
    const [, y, m, d, h = "0", min = "0", sec = "0"] = match;
    const year = Number(y), month = Number(m), day = Number(d);
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (!year || month < 1 || month > 12 || day < 1 || day > days[month - 1] || Number(h) > 23 || Number(min) > 59 || Number(sec) > 59) return "日期或时间超出有效范围";
  }
}
