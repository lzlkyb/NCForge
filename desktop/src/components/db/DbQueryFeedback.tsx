import { Icon } from "../ui/icon";
import { thousands } from "../../lib/db";
import { useTaskElapsed } from "../../hooks/useTaskElapsed";
import { useViewActive } from "../../lib/viewActivity";
import { cancelOperation, canCancelOperation, type Operation } from "../../lib/operations";
import { DbQueryDetails } from "./DbQueryDetails";
import { QueryCompletionMark } from "./DbQueryMotion";

/** Isolate the clock from the editor, grid and live region. */
export function QueryElapsed({ startedAt }: { startedAt: number }) {
  const seconds = useTaskElapsed(useViewActive(), startedAt, startedAt);
  return <span className="dbx-query-time" aria-live="off"> · 已用 {seconds} 秒</span>;
}
export function DbQueryStatus({ operation, previousAt, sql, settling = false, stop = false }: { operation: Operation | null; previousAt?: number; sql?: string; settling?: boolean; stop?: boolean }) {
  if (!operation) return <span className="dbx-query-status" aria-hidden="true" />;
  const active = operation.endedAt === undefined;
  const progress = operation.progress;
  const script = (progress?.total ?? 0) > 1;
  const cost = operation.endedAt === undefined ? 0 : Math.max(0, operation.endedAt - operation.startedAt);
  const old = previousAt !== undefined && previousAt < operation.startedAt;
  const text = active
    ? operation.state === "cancelling" ? "等待数据库停止确认"
      : script ? `执行脚本 · ${thousands(progress?.done ?? 0)} / ${thousands(progress?.total ?? 0)} 条` : operation.phase === "等待数据库返回" ? "正在查询" : operation.phase
    : operation.state === "cancelled" ? operation.detail?.startsWith("连接未建立") ? "未执行 · 连接未建立" : "执行已停止"
      : operation.state === "failed" ? script ? "脚本执行有失败" : "执行失败"
        : operation.state === "partial" ? "部分完成" : script ? "脚本执行完成" : "执行完成";
  return <span className="dbx-query-status" data-dbq-status data-state={operation.state} title={operation.detail ?? text}>
    {operation.state === "success" ? <QueryCompletionMark animate={settling} /> : <Icon name={active ? operation.state === "cancelling" ? "stop" : "activity" : operation.state === "failed" || operation.state === "partial" ? "alert" : "stop"} size={16} />}
    <span className="dbx-query-status-text" role="status">{text}
      {old && " · 上次结果"}
      {!active && script && progress && ` · 已处理 ${thousands(progress.done)} / ${thousands(progress.total ?? 0)} 条`}
      {!active && !script && cost > 0 && ` · ${cost < 1000 ? `${Math.round(cost)}ms` : `${(cost / 1000).toFixed(1)}s`}`}
    </span>
    {active && operation.visible && operation.state !== "cancelling" && <QueryElapsed startedAt={operation.startedAt} />}
    <DbQueryDetails key={operation.id} operation={operation} sql={sql} />
    {stop && active && canCancelOperation(operation.id) && <button type="button" className="dbx-btn ghost dbq-stop" disabled={operation.state === "cancelling"} onClick={() => void cancelOperation(operation.id)}><Icon name="stop" size={16} />{operation.state === "cancelling" ? "确认中" : "停止"}</button>}
  </span>;
}
