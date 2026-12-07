import { useId, useRef, useState } from "react";
import { Modal } from "../ui/Modal";
import { planGridPaste } from "../../lib/gridPaste";
import { gridCellIssue } from "../../lib/gridCellValidation";
import type { Cell, ColumnMeta } from "../../lib/dbApi";
import type { GridEdit } from "./gridEdit";
import type { selectionBounds } from "../../lib/gridViewport";

export function GridFillDialog({ rows, columns, order, visible, bounds, edit, onClose }: {
  rows: Cell[][]; columns: ColumnMeta[]; order: number[]; visible: number[];
  bounds: ReturnType<typeof selectionBounds>; edit?: GridEdit; onClose: () => void;
}) {
  const [text, setText] = useState("");
  const id = useId();
  const initial = useRef({ rows, columns, order, visible, bounds });
  const snapshot = initial.current;
  const stale = snapshot.rows !== rows || snapshot.columns !== columns || snapshot.order !== order || snapshot.visible !== visible
    || JSON.stringify(snapshot.bounds) !== JSON.stringify(bounds) || !edit?.onEditMany;
  const plan = bounds && edit ? planGridPaste([[text || null]], { r: order[bounds.rowStart], c: visible[bounds.colStart] }, bounds,
    order, visible, edit.canEdit, edit.blockedReason, (col, value) => gridCellIssue(columns[col], value)) : null;
  return <Modal open onClose={onClose} ariaLabel="填充选区" className="dbx-paste-review modal-surface">
    <header><h3>填充选区</h3><button type="button" className="dbx-btn ghost" onClick={onClose}>取消</button></header>
    <div className="dbx-paste-body">
      <p>计划填充 <b>{plan?.total ?? 0}</b> 格 · 可应用 <b>{plan?.cells.length ?? 0}</b> 格 · 受阻 <b>{plan?.blocked.length ?? 0}</b> 格</p>
      <label htmlFor={id}>统一填充值</label>
      <textarea id={id} className="dbx-fill-value dbx-inp" data-autofocus value={text} onChange={e => setText(e.target.value)} placeholder="输入完整内容；留空表示 NULL" />
      <p>确认前不会修改任何单元格。填充后进入本地草稿，可在网格中用 Ctrl+Z 整次撤销。</p>
      {stale && <p role="alert">结果或选区已经变化，请取消并重新选择。</p>}
      {!!plan?.blocked.length && <div className="dbx-paste-warning" role="alert">{plan.blocked.length} 格受阻，只有明确选择部分应用后才填充其他格。
        <ul>{plan.blocked.slice(0, 10).map((cell, i) => <li key={i}>第 {cell.row} 行 · 第 {cell.col} 列：{cell.reason}</li>)}</ul>
      </div>}
    </div>
    <footer><button type="button" className="dbx-btn" onClick={onClose}>取消填充</button>
      <button type="button" className="dbx-btn pri" disabled={stale || !plan?.cells.length} onClick={() => { if (!stale && plan?.cells.length) { edit?.onEditMany?.(plan.cells); onClose(); } }}>
        {plan?.blocked.length ? "仅填充可编辑的 " : "填充 "}{plan?.cells.length ?? 0} 格到草稿
      </button></footer>
  </Modal>;
}
