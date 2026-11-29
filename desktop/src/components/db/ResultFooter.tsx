import type { ReactNode } from "react";
import { Icon } from "../ui/icon";

/** 结果表底栏：左半是调用方塞的按钮（表页的保存 / 预览 SQL），右半是位置与选区信息。
 *
 *  拆成独立组件是体量原因（`ResultTable` 顶到 300 行线）：这里只有显示，没有状态。 */
export function ResultFooter({ foot, meta, selectionAdjusted, bounds, running, pending }: {
  foot?: ReactNode;
  meta: ReactNode;
  selectionAdjusted: boolean;
  bounds: { rowStart: number; rowEnd: number; colStart: number; colEnd: number } | null;
  running?: boolean;
  pending: boolean;
}) {
  return (
    <div className="dbx-result-footer">
      {foot}
      <div className="dbx-result-position">
        {!foot && meta}
        {selectionAdjusted && <span role="status">选区已调整</span>}
        {bounds && <span>选中 {bounds.rowEnd - bounds.rowStart + 1} 行 × {bounds.colEnd - bounds.colStart + 1} 列</span>}
        {(running || pending) && <span className="dbx-busy" role="status"><Icon name="spinner" size={16} />{running ? "执行中…" : "正在整理结果…"}</span>}
      </div>
    </div>
  );
}
