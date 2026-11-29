import { Dialog, DialogHeader, DialogTitle } from "../ui/dialog";

/** 「跳转到行列」：按当前筛选、排序、列顺序的序号定位到某一格。
 *
 *  拆成独立组件是体量原因（`ResultTable` 顶到 300 行线）：校验、输入与提交都在这里，
 *  父组件只负责把序号换算成 `gridApi.goTo`。 */
export function ResultJumpDialog({ value, rowCount, columnCount, onChange, onClose, onJump }: {
  value: { row: string; column: string };
  rowCount: number;
  columnCount: number;
  onChange: (next: { row: string; column: string }) => void;
  onClose: () => void;
  onJump: (row: number, column: number) => void;
}) {
  const row = Number(value.row), column = Number(value.column);
  const valid = Number.isInteger(row) && row >= 1 && row <= rowCount
    && Number.isInteger(column) && column >= 1 && column <= columnCount;
  return (
    <Dialog open onClose={onClose} ariaLabel="跳转到行列">
      <DialogHeader><DialogTitle>跳转到行列</DialogTitle></DialogHeader>
      <form className="flex flex-col gap-3" onSubmit={event => {
        event.preventDefault();
        if (!valid) return;
        onJump(row, column);
      }}>
        <label className="flex items-center justify-between gap-3">行号（1–{rowCount}）<input autoFocus type="number" min={1} max={rowCount} value={value.row} className="dbx-inp" onChange={event => onChange({ ...value, row: event.target.value })} /></label>
        <label className="flex items-center justify-between gap-3">列号（1–{columnCount}）<input type="number" min={1} max={columnCount} value={value.column} className="dbx-inp" onChange={event => onChange({ ...value, column: event.target.value })} /></label>
        <span className="dbx-muted">以当前筛选、排序和列顺序为准。</span>
        <div className="dbx-filter-actions"><button type="button" className="dbx-btn" onClick={onClose}>取消</button><button type="submit" className="dbx-btn pri" disabled={!valid}>跳转</button></div>
      </form>
    </Dialog>
  );
}
