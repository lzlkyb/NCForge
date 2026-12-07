import type { Cell, ColumnMeta } from "../../lib/dbApi";
import type { RowChange } from "../../lib/dbOptimisticEdit";

/** Real before/after values and row identity, including inserts and deletes. */
export function ChangeReview({ changes, columns, rows, pk, zh, disabled, onUndo, onLocate }: {
  changes: RowChange[]; columns: ColumnMeta[]; rows: Cell[][]; pk: string[];
  zh?: Record<string, string>; disabled?: boolean;
  onUndo: (change: RowChange) => void; onLocate?: (row: number, column: number) => void;
}) {
  const text = (v: Cell) => v === null ? "NULL" : String(v);
  const kinds = { insert: "新增", update: "修改", delete: "删除" };
  return <div className="dbx-change-review" aria-label="数据修改复核"><table>
    <thead><tr><th>字段</th><th>数据库原值</th><th>草稿新值</th><th>操作</th></tr></thead>
    {changes.map(change => <tbody key={change.kind + ":" + change.row}>
      <tr className="dbx-change-record"><th colSpan={3}>{kinds[change.kind]} · 记录 {change.row + 1}<small>{pk.map(n => {
        const c = columns.findIndex(col => col.name.toUpperCase() === n.toUpperCase());
        return n + "=" + text(rows[change.row]?.[c] ?? null);
      }).join(" · ") || (change.kind === "insert" ? "新增本地行" : "使用已确认的定位键")}</small></th>
        <td><button type="button" className="dbx-lk" disabled={disabled} onClick={() => onUndo(change)}>撤销此项</button></td></tr>
      {change.kind === "delete" ? <tr><td colSpan={4}>整行删除{onLocate && <button type="button" className="dbx-lk" onClick={() => onLocate(change.row, 0)}>定位记录</button>}</td></tr>
        : change.cells.map(cell => <tr key={cell.column}><td>{columns[cell.column]?.name}<small>{zh?.[columns[cell.column]?.name.toLowerCase()]}</small></td><td className="dbx-review-old">{text(cell.before)}</td><td className="dbx-review-new">{text(cell.after)}</td><td>{onLocate && <button type="button" className="dbx-lk" onClick={() => onLocate(change.row, cell.column)}>定位</button>}</td></tr>)}
    </tbody>)}
  </table></div>;
}
