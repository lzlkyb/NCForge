import { Icon } from "../ui/icon";
import type { Operation } from "../../lib/operations";
import type { SqlBatch } from "../../lib/dbStore";
import { useAppHidden } from "../../lib/appVisibility";
import { useTaskElapsed } from "../../hooks/useTaskElapsed";
import { DbQueryDetails } from "./DbQueryDetails";
import "../../db-query-motion.css";

function QueryWeave() {
  const hidden = useAppHidden();
  return <svg className="dbq-weave" data-paused={hidden || undefined} width="184" height="104" viewBox="0 0 184 104" fill="none" aria-hidden="true">
    <rect className="dbq-weave-frame" x="59" y="20" width="106" height="64" rx="5" />
    <path className="dbq-weave-guide" d="M59 36H165M59 52H165M59 68H165M93 20V84M129 20V84" />
    {[0, 1, 2, 3].map(row => <g key={row} className={`dbq-weave-row dbq-weave-row-${row}`}>
      <path d={`M10 52H29C44 52 42 ${28 + row * 16} 57 ${28 + row * 16}H71`} pathLength="1" className="dbq-weave-in" />
      <rect x="60" y={21 + row * 16} width="104" height="14" rx="2" className="dbq-weave-land" />
      <path d={`M68 ${28 + row * 16}H83M103 ${28 + row * 16}H119M139 ${28 + row * 16}H155`} className="dbq-weave-data" />
    </g>)}
  </svg>;
}
export function QueryCompletionMark({ animate }: { animate: boolean }) {
  return <svg className="dbq-completion" data-animate={animate || undefined} width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m3 8 3.2 3.2L13 4.4" pathLength="1" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}
export function DbQueryTrack({ operation, settling = false, enabled = true }: { operation: Operation | null; settling?: boolean; enabled?: boolean }) {
  const hidden = useAppHidden();
  if (!operation || !enabled) return null;
  const running = operation.endedAt === undefined && operation.visible && operation.state === "running";
  return <span className="dbq-track" data-state={operation.state} data-running={running || undefined} data-settling={settling || undefined} data-paused={hidden || undefined} aria-hidden="true"><i /></span>;
}
function WaitingTime({ operation }: { operation: Operation }) {
  const seconds = useTaskElapsed(operation.endedAt === undefined, operation.startedAt, operation.id);
  return <><span className="dbq-wait-time">已用 {seconds} 秒</span>{seconds >= 10 && <p className="dbq-long-note">数据库仍在执行。可以继续编辑 SQL、查看其他结果，或停止查询。</p>}</>;
}
export function DbQueryWaiting({ operation, source, state = "running", index, sql, batch }: { operation: Operation | null; source?: string; state?: "running" | "queued" | "skipped"; index?: number; sql?: string; batch?: SqlBatch }) {
  const cancelling = state === "running" && operation?.state === "cancelling";
  const waiting = state === "running" && !cancelling;
  return <div className="dbq-wait-container"><div className="dbq-wait" data-state={cancelling ? "cancelling" : state}>
    {waiting ? operation?.visible && <QueryWeave /> : <Icon name={cancelling || state === "skipped" ? "stop" : "clock"} size={24} />}
    <strong role="status">{cancelling ? "等待数据库停止确认" : state === "queued" ? "等待执行" : state === "skipped" ? "未执行" : "正在执行查询"}{index !== undefined && ` ${index}`}</strong>
    <p>{cancelling ? "停止请求已发送，收到数据库回复后更新实际结果" : state === "queued" ? "前一条完成后继续执行，返回结果不会切走其他结果" : state === "skipped" ? "本次执行已结束，完成的结果仍可查看" : operation?.phase ?? "等待数据库返回"}</p>
    {source && <span className="dbq-query-source">{source}</span>}
    {waiting && operation?.visible && <WaitingTime operation={operation} />}
    {operation && <DbQueryDetails operation={operation} sql={sql} />}
    {batch && batch.statements.length > 1 && <DbQueryQueue batch={batch} />}
  </div></div>;
}
/** Bounded window even for scripts with thousands of statements. */
export function DbQueryQueue({ batch }: { batch: SqlBatch }) {
  const start = Math.max(0, Math.min(batch.statements.length - 5, (batch.activeIndex ?? batch.completed + 1) - 2));
  return <ol className="dbq-queue" aria-label="脚本执行队列">{batch.statements.slice(start, start + 5).map(statement => {
    const state = statement.index <= batch.completed ? "已处理" : statement.index === batch.activeIndex ? "执行中" : batch.status === "running" ? "等待" : "未执行";
    return <li key={statement.index}><span>{statement.index}</span><code>{statement.sql.replace(/\s+/g, " ").trim()}</code><span>{state}</span></li>;
  })}</ol>;
}
