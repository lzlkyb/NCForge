import { useState } from "react";
import { Dialog, DialogHeader, DialogTitle } from "../ui/dialog";
import type { ColumnMeta } from "../../lib/dbApi";

/** Exact-value filtering stays local to loaded rows; SQL requery remains a separate action. */
export function ResultColumnFilter({ column, onApply, onClose }: { column: ColumnMeta; onApply: (value: string | null) => void; onClose: () => void }) {
  const [value, setValue] = useState(""), [empty, setEmpty] = useState(false);
  return <Dialog open ariaLabel="筛选已加载行" onClose={onClose}>
    <DialogHeader><DialogTitle>筛选 {column.name}</DialogTitle></DialogHeader>
    <form onSubmit={event => { event.preventDefault(); onApply(empty ? null : value); }}>
      <p className="dbx-muted">仅显示本列值完全相等的已加载行，不重新查询数据库。</p>
      <label>等于<input autoFocus className="dbx-inp" value={value} disabled={empty} onChange={event => setValue(event.target.value)} /></label>
      <label><input type="checkbox" checked={empty} onChange={event => setEmpty(event.target.checked)} />只看 NULL（数据库空值）</label>
      <div className="dbx-filter-actions"><button type="button" className="dbx-btn ghost" onClick={onClose}>取消</button><button type="submit" className="dbx-btn">应用筛选</button></div>
    </form>
  </Dialog>;
}
