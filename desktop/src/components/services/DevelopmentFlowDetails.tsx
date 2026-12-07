import { useSyncExternalStore } from "react";
import { cancelOperation, subscribeOperations } from "../../lib/operations";
import { developmentControlsBusy, retryDevelopmentFlow, type DevelopmentSnapshot } from "../../lib/developmentFlowSession";
import { sameDevelopmentRoot } from "../../lib/developmentFlow";
import { useWorkspaceSelector } from "../../lib/workspaceSession";
import { openServicePanel } from "../../lib/servicePanel";
import { Icon } from "../ui/icon";

const stateText = { pending: "未执行", running: "执行中", success: "已确认", failed: "未完成", cancelled: "已取消" };
export function DevelopmentFlowSteps({ snapshot }: { snapshot: DevelopmentSnapshot }) {
  return <ol className="development-stage-list" aria-label="实际开发步骤">{snapshot.steps.map(step => <li key={step.id} data-state={step.state} aria-current={step.state === "running" ? "step" : undefined}>
    <Icon name={step.state === "success" ? "check" : step.state === "failed" ? "alertTriangle" : step.state === "running" ? "spinner" : "clock"} size={16} className={step.state === "running" && snapshot.state !== "cancelling" ? "animate-spin" : ""} aria-hidden="true" />
    <span>{step.label}</span><small>{stateText[step.state]}</small>
  </li>)}</ol>;
}

export function DevelopmentFlowSource({ snapshot }: { snapshot: DevelopmentSnapshot }) {
  return <dl className="development-source">
    <div><dt>工作区</dt><dd>{snapshot.root}</dd></div>
    {snapshot.projects && <><div><dt>中间件工程</dt><dd>{snapshot.projects.middleware}</dd></div>{snapshot.projects.client && <div><dt>客户端工程</dt><dd>{snapshot.projects.client}</dd></div>}</>}
    {snapshot.startedAt !== null && <div><dt>任务记录</dt><dd>#{snapshot.operationId} · {new Date(snapshot.startedAt).toLocaleString("zh-CN", { hour12: false })}</dd></div>}
  </dl>;
}

export function DevelopmentFlowActions({ snapshot, onReveal }: { snapshot: DevelopmentSnapshot; onReveal?: () => void }) {
  const root = useWorkspaceSelector(s => s.root);
  const busy = useSyncExternalStore(subscribeOperations, developmentControlsBusy, () => false);
  const sameRoot = sameDevelopmentRoot(root, snapshot.root ?? "");
  const running = snapshot.state === "running" || snapshot.state === "cancelling";
  return <div className="development-task-actions">
    <button type="button" className="sv-btn" disabled={!sameRoot} title={sameRoot ? "返回任务来源与服务日志" : "请先返回任务所属工作区"} onClick={() => { openServicePanel(); onReveal?.(); }}><Icon name="log" size={16} />查看服务日志</button>
    {snapshot.state === "failed" && <button type="button" className="sv-btn sv-btn-primary" disabled={!sameRoot || busy} title="重新核验工作区与所选准备步骤，保留已运行服务" onClick={() => { if (snapshot.operationId !== null) void retryDevelopmentFlow(snapshot.operationId); }}><Icon name="refresh" size={16} />重试流程</button>}
    {running && <button type="button" className="sv-btn" disabled={snapshot.state === "cancelling"} onClick={() => { if (snapshot.operationId !== null) void cancelOperation(snapshot.operationId); }}>{snapshot.state === "cancelling" ? "等待取消确认…" : "停止流程"}</button>}
  </div>;
}
