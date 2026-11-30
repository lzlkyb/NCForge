import { toast } from "../ui/toast";
import { connOf, openTableFollowup, rtOf, type TableTab } from "../../lib/dbStore";
import type { ResultExecutionContext } from "../../lib/dbResultContext";
import { resultTargetIssue } from "../../lib/dbResultContext";
import type { ResultFollowup } from "../../lib/dbResultFollowup";
import { ResultFollowupDialog } from "./ResultFollowupDialog";

/** 表页「按条件查整表」弹窗：目标校验与打开新表页都在这里，调用方只管开关。 */
export function TableFollowupHost({ tab, tableRef, order, context, followup, onClose }: {
  tab: TableTab; tableRef: string; order: string;
  context: ResultExecutionContext; followup: ResultFollowup & { predicate: string }; onClose: () => void;
}) {
  const rt = rtOf(tab.connId);
  return <ResultFollowupDialog query={followup} target={`${context.source} · ${tableRef}`}
    onClose={onClose} onRun={() => {
      const issue = resultTargetIssue(context, connOf(tab.connId), rt.currentSchema ?? rt.info?.schema);
      if (issue) { toast(issue, "warning"); return; }
      openTableFollowup(tab, tab.table, { where: followup.predicate, params: followup.params, order });
      onClose();
    }} />;
}