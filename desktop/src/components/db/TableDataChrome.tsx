import { useState, type ReactNode } from "react";
import { TableTransferActions, type TableTransfer } from "./TableTransferActions";

/** 网格按每次查询重建，条件输入和查询按钮仍留在同一 DOM 中，连续键盘查询不会丢焦点。 */
export function TableDataChrome({ query, conditions, hasResult, transfer, feedback, reveal, children }: {
  query?: ReactNode; conditions?: ReactNode; hasResult: boolean; transfer: TableTransfer;
  feedback?: ReactNode; reveal?: boolean;
  children: (toolbarTarget: HTMLDivElement | null) => ReactNode;
}) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  return <div className="dbx-table-data-chrome" data-dbq-reveal={reveal || undefined}>
    <div className="dbx-rbar dbx-result-tools dbx-table-query-standalone" role="toolbar" aria-label="表数据操作">
      {query}
      <div ref={setHost} className="dbx-table-toolbar-host" hidden={!hasResult} />
      {!hasResult && <TableTransferActions {...transfer} />}
      {feedback}
    </div>
    {conditions}
    {children(host)}
  </div>;
}
