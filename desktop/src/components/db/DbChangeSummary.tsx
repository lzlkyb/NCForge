import { useState } from "react";
import type { Cell, ColumnMeta } from "../../lib/dbApi";
import type { RowChange } from "../../lib/dbOptimisticEdit";
import { ChangeReview } from "./ChangeReview";

export function DbChangeSummary({ changes, columns, rows, pk, zh, target, autoCommit, disabled, onUndo, onLocate }: {
  changes: RowChange[]; columns: ColumnMeta[]; rows: Cell[][]; pk: string[];
  zh?: Record<string, string>; target?: string; autoCommit?: boolean; disabled?: boolean;
  onUndo: (change: RowChange) => void; onLocate?: (row: number, column: number) => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [sql, setSql] = useState(false);
  const key = (change: RowChange) => change.kind + ":" + change.row;
  const chosen = changes.find(change => key(change) === selected);
  const shown = chosen ? [chosen] : changes;
  const kinds = { insert: "新增", update: "修改", delete: "删除" };
  if (!changes.length) return null;
  return <>
    <div className="dbx-review-context"><strong>写回目标</strong> {target ?? "当前查询目标"}<span className="dbx-sp" /><span>{autoCommit === true ? "自动提交" : autoCommit === false ? "手动提交" : "事务模式待确认"}</span></div>
    <div className="dbx-review-body">
      <nav className="dbx-review-nav" aria-label="待写回记录">
        <button type="button" className="dbx-btn ghost" aria-pressed={!chosen} onClick={() => setSelected(null)}>全部变更 <b>{changes.length}</b></button>
        {changes.map(change => <button type="button" className="dbx-btn ghost" key={key(change)} aria-pressed={key(chosen ?? changes[0]) === key(change) && !!chosen} onClick={() => setSelected(key(change))}>
          <span className="dbx-change-dot" /><span>{kinds[change.kind]} · 记录 {change.row + 1}<small>{change.cells.length} 个字段</small></span></button>)}
      </nav>
      <div className="dbx-review-detail">
        <div className="dbx-review-tabs" role="group" aria-label="复核内容"><button type="button" aria-pressed={!sql} onClick={() => setSql(false)}>字段变化</button><button type="button" aria-pressed={sql} onClick={() => setSql(true)}>SQL 预览</button><span className="dbx-sp" /><span>按删 → 改 → 增执行，冲突时停止</span></div>
        {sql ? <pre className="dbx-review-sql">{shown.map(c => c.sql + ";\n-- 绑定参数: " + JSON.stringify(c.params)).join("\n\n")}</pre>
          : <ChangeReview changes={shown} columns={columns} rows={rows} pk={pk} zh={zh} disabled={disabled} onUndo={onUndo} onLocate={onLocate} />}
      </div>
    </div>
  </>;
}
