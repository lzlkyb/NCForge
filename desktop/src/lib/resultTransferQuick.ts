import { defaultTransferOptions, type TransferFormat } from "./resultTransfer";
import { copyTransfer } from "./resultTransferClipboard";
import { scopeIndices, selectionIndices, type TransferFrame } from "./resultTransferContext";
import type { QuerySource, SourceCode } from "./sqlSource";
import type { Cell } from "./dbApi";

/**
 * 快捷 INSERT 用正则从 FROM 后抓第一张表；多表关联 / 子查询 / dblink 时抓到的
 * 几乎必然不是该写进去的目标表（复制出来是 `INSERT INTO 表A (别名列…)`，跑不通）。
 * 注意与「能否编辑」是两回事：聚合 / 窗口 / 去重只是行不能写回，目标表依然明确。
 * 这里只认 SQL 来源类驳回码，返回可直接展示给用户的原因。
 */
const unreliableTableCodes: ReadonlySet<SourceCode> = new Set<SourceCode>([
  "no-sql", "not-select", "multi", "union", "no-table", "table-name",
  "dblink", "table-function", "join", "subquery", "recursive-cte", "cte",
]);
export function insertTargetIssue(source: QuerySource): string | undefined {
  if (!unreliableTableCodes.has(source.code)) return undefined;
  return `${source.reason || "无法从这条 SQL 确定目标表"}；若要 INSERT，请在高级复制里指定目标表`;
}

/**
 * 这个格式在当前选区上能不能一键跑通。判据和 `quickCopyTransfer` 里的兜底必须一致：
 * `where` 只认单列，`insert` 要有能猜出来的目标表，其余格式对任何选区都成立。
 * 用于格式菜单的灰态判断；普通复制不读取格式偏好。代价是 O(列数)。
 */
export function quickCopyUsable(frame: TransferFrame, format: TransferFormat): boolean {
  const columns = selectionIndices(frame).length;
  if (!columns) return false;
  if (format === "where") return columns === 1;
  if (format === "insert") return !!frame.source.table && frame.source.table !== "表名" && !frame.source.tableIssue;
  return true;
}

export async function quickCopyTransfer(frame: TransferFrame, format: TransferFormat = "tsv", raw = false, edits?: ReadonlyMap<string, Cell>, flags: { header?: boolean; original?: boolean } = {}): Promise<boolean> {
  const options = defaultTransferOptions(format);
  options.columnIndices = [...selectionIndices(frame)]; options.columnLabels = frame.labels;
  if (!options.columnIndices.length) return false;
  options.table = frame.source.tableIssue || frame.source.table === "表名" ? "" : frame.source.table ?? "";
  options.header = flags.header ? "name" : "none";
  if (format === "where") options.keys = [options.columnIndices[0]];
  const indices = scopeIndices(frame, frame.selection ? "selection" : "filtered");
  const base = flags.original ? frame.data.originalRows ?? frame.data.rows : frame.data.rows;
  const rows = indices.map(r => base[r] ?? []);
  if (!flags.original && edits?.size) {
    const positions = new Map(indices.map((r, i) => [r, i]));
    for (const [key, value] of edits) {
      const separator = key.indexOf(":");
      const r = Number(key.slice(0, separator)), c = Number(key.slice(separator + 1));
      const i = positions.get(r);
      if (i === undefined || c < 0 || c >= rows[i].length) continue;
      if (rows[i] === frame.data.rows[r]) rows[i] = [...rows[i]];
      rows[i][c] = value;
    }
  }
  const original = frame.data.originalRows ?? frame.data.rows;
  const data = { columns: frame.data.columns, rows, query: frame.source.sql,
    originalRows: frame.data.originalRows || format === "update" ? indices.map(r => original[r] ?? []) : undefined };
  return copyTransfer(data, options, frame.source, !flags.header && (raw || (format === "tsv" && !!frame.selection && data.rows.length === 1 && options.columnIndices.length === 1)));
}
