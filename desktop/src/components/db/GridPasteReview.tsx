import { Modal } from "../ui/Modal";
import type { GridPastePlan } from "../../lib/gridPaste";

export function GridPasteReview({ plan, stale, onApply, onClose }: {
  plan?: GridPastePlan; stale: boolean; onApply: () => void; onClose: () => void;
}) {
  return <Modal open={!!plan} onClose={onClose} ariaLabel="粘贴检查" className="dbx-paste-review modal-surface">
    {plan && <>
      <header><h3>粘贴检查</h3><button type="button" className="dbx-btn ghost" onClick={onClose}>取消</button></header>
      <div className="dbx-paste-body">
        <p>计划粘贴 <b>{plan.total}</b> 格 · 可应用 <b>{plan.cells.length}</b> 格 · 受阻 <b>{plan.blocked.length}</b> 格</p>
        <p className="dbx-paste-warning" role="alert">{stale ? "结果或编辑权限已经变化，请取消并重新粘贴。" : "尚未应用任何内容。受阻位置保留空缺，后续值不会前移。"}</p>
        <div className="dbx-paste-list"><table><thead><tr><th>目标位置（显示顺序）</th><th>阻止原因</th></tr></thead><tbody>
          {plan.blocked.slice(0, 20).map((cell, i) => <tr key={i}><td>第 {cell.row} 行 · 第 {cell.col} 列</td><td>{cell.reason}</td></tr>)}
        </tbody></table></div>
        {plan.blocked.length > 20 && <p>另有 {plan.blocked.length - 20} 格受阻。</p>}
        <p>取消后可调整选区或剪贴板，再完整粘贴。</p>
      </div>
      <footer><button type="button" className="dbx-btn" data-autofocus onClick={onClose}>取消粘贴</button>
        <button type="button" className="dbx-btn pri" disabled={stale || !plan.cells.length} onClick={onApply}>仅应用可编辑的 {plan.cells.length} 格</button></footer>
    </>}
  </Modal>;
}
