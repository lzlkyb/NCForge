import { thousands } from "../../lib/db";
import { ResultPageSize } from "./ResultPageSize";

/** 结果集页脚的状态片：已读行数、耗时、完整性、每批行数，以及续取/失效提示。 */
export function ResultSetStatus({ rows, ms, complete, expired, snapshotOnly, disconnected, moreError, stale, size, disabled, onPageSize }: {
  rows: number; ms: number; complete: boolean; expired: boolean;
  snapshotOnly: boolean; disconnected?: boolean; moreError?: string; stale?: boolean;
  size: number; disabled?: boolean; onPageSize: (size: number) => void;
}) {
  return <>
    <strong>已加载 {thousands(rows)} 行</strong>
    <span>{thousands(ms)} ms</span>
    <span className="dbx-completeness" data-partial={!complete || undefined}>{complete ? "完整结果" : expired ? "部分结果" : "尚未取完"}</span>
    {!snapshotOnly && !disconnected && <ResultPageSize size={size} label="每批" disabled={disabled} onChange={onPageSize} />}
    {moreError && <span role="status">{moreError}</span>}
    {stale && <span role="status" data-stale="1">事务已回滚，结果可能过期 · 重新执行</span>}
    {expired && !moreError && <span role="status">游标已失效 · 重新执行可刷新结果</span>}
  </>;
}