import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Icon } from "../ui/icon";
import type { Cell, ColumnMeta } from "../../lib/dbApi";
import type { RowChange } from "../../lib/dbOptimisticEdit";
import { DbChangeSummary } from "./DbChangeSummary";

/** Inline review shares the same real write plan on table pages and SQL result sets. */
export function DbWritebackDialog({ open, changes, columns, rows, pk, zh, target, autoCommit, saving, error, onUndo, onUndoAll, onSubmit, onClose, onLocate }: {
  open: boolean; changes: RowChange[]; columns: ColumnMeta[]; rows: Cell[][]; pk: string[];
  zh?: Record<string, string>; target?: string; autoCommit?: boolean; saving: boolean; error?: string;
  onUndo: (change: RowChange) => void; onUndoAll: () => void;
  onSubmit: () => void; onClose: () => void; onLocate?: (row: number, column: number) => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const [notice, setNotice] = useState("");
  const latest = useRef({ changes, onSubmit }); latest.current = { changes, onSubmit };
  const submit = () => {
    const reviewed = JSON.stringify(changes);
    const flush = new Event("ncforge-grid-flush", { cancelable: true });
    // Flushing can rebuild the plan and save closure: never execute the pre-flush callback.
    flushSync(() => ref.current?.closest(".dbx-result-table")?.querySelector(".dbx-grid")?.dispatchEvent(flush));
    if (flush.defaultPrevented) { setNotice("编辑目标已变化，请先取消当前输入再重新复核"); return; }
    if (JSON.stringify(latest.current.changes) !== reviewed) {
      setNotice("输入已同步到复核，请核对后再次点击写回"); return;
    }
    setNotice(""); latest.current.onSubmit();
  };
  useEffect(() => {
    if (!open) return;
    const panel = ref.current;
    const grid = panel?.closest(".dbx-result-table")?.querySelector<HTMLElement>('[role="grid"]');
    panel?.focus({ preventScroll: true });
    return () => { if (grid?.isConnected) grid.focus({ preventScroll: true }); };
  }, [open]);
  if (!open) return null;
  return <section ref={ref} className="dbx-writeback-review" tabIndex={-1} aria-label="变更复核" onKeyDown={event => {
    if (event.key === "Escape" && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) { event.preventDefault(); event.stopPropagation(); onClose(); }
  }}>
    <header><strong>变更复核</strong><span className="dbx-local-draft">仅本地草稿 · {changes.length} 行</span><span className="dbx-sp" />
      <button type="button" className="dbx-btn ghost" onClick={onClose} aria-label="关闭复核，保留草稿"><Icon name="close" size={16} /></button></header>
    <DbChangeSummary changes={changes} columns={columns} rows={rows} pk={pk} zh={zh} target={target} autoCommit={autoCommit} disabled={saving} onUndo={onUndo} onLocate={onLocate} />
    {!changes.length && <p className="dbx-review-empty">没有待写回的修改</p>}
    <footer><span role={error ? "alert" : notice ? "status" : undefined}>{error || notice || (autoCommit === true ? "写回成功后由当前会话自动提交。" : autoCommit === false ? "写回后仍待提交；共享会话的提交会包含其他表页写入。" : "事务模式尚未确认，请先核对当前会话。")}</span><span className="dbx-sp" />
      <button type="button" className="dbx-btn ghost" disabled={saving || !changes.length} onClick={onUndoAll}>撤销本地修改</button>
      <button type="button" className="dbx-btn pri" disabled={saving || !changes.length || !!error} onClick={submit}><Icon name={saving ? "spinner" : "check"} size={16} />{saving ? "写回中…" : "写回 " + changes.length + " 行"}</button></footer>
  </section>;
}
