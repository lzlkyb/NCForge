import { toast } from "../components/ui/toast";
import { confirmProdWrite } from "./dbConfirm";
import type { RowChange } from "./dbOptimisticEdit";
import { writeTargetIssue, type ResultExecutionContext } from "./dbResultContext";
import { connOf, rtOf, sqlTabOf } from "./dbStore";
import { operationActive, type OperationHandle } from "./operations";

export function currentWriteTargetIssue(connId: string, context: ResultExecutionContext | undefined, session?: { tabId: string; slot?: string | null }) {
  if (!context) return null;
  if (session) {
    const tab = sqlTabOf(session.tabId);
    if (!tab || tab.connId !== connId || (tab.slot ?? null) !== (session.slot ?? null)) {
      return "本次查询的会话已变化，请重新查询后再写回。";
    }
  }
  if (operationActive(`db.schema:${connId}`)) return "正在切换 schema，请重新查询后再写回。";
  const runtime = rtOf(connId);
  return writeTargetIssue(context, connOf(connId), runtime.currentSchema ?? runtime.info?.schema);
}

export async function confirmWriteTarget(task: OperationHandle, targetIssue: () => string | null,
  tabId: string, connId: string, changes: RowChange[], schema?: string): Promise<boolean> {
  if (!(await confirmProdWrite(tabId, connId, changes.map(change => change.sql).join(";\n"), { schema, rows: changes.length }))) {
    task.finish("cancelled", "未确认写回，未执行写入");
    return false;
  }
  const issue = targetIssue();
  if (!issue) return true;
  task.finish("cancelled", "写回目标已变化，未执行写入");
  toast(issue, "warning");
  return false;
}
