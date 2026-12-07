import { useState } from "react";
import { useSessionStore } from "../../lib/sessionStore";
import { developmentFlowStore, openDevelopmentTask, type DevelopmentSnapshot } from "../../lib/developmentFlowSession";
import { sameDevelopmentRoot } from "../../lib/developmentFlow";
import { useWorkspaceSelector } from "../../lib/workspaceSession";
import { Icon } from "../ui/icon";
import { TaskFeedback } from "../ui/TaskFeedback";
import { DevelopmentFlowActions, DevelopmentFlowSteps } from "./DevelopmentFlowDetails";
import "../../development-flow.css";

/** 收起仅影响视图；执行器与任务记录继续由会话持有。 */
export function DevelopmentFlowSummary() {
  const snapshot = useSessionStore(developmentFlowStore), root = useWorkspaceSelector(s => s.root);
  if (snapshot.state === "idle" || !sameDevelopmentRoot(root, snapshot.root ?? "")) return null;
  return <Summary key={snapshot.operationId} snapshot={snapshot} />;
}
function Summary({ snapshot }: { snapshot: DevelopmentSnapshot }) {
  const [collapsed, setCollapsed] = useState(false);
  const running = snapshot.state === "running" || snapshot.state === "cancelling";
  return <section className="development-summary" data-state={snapshot.state} aria-label="开发流程">
    <header><Icon name={snapshot.state === "failed" ? "alertTriangle" : snapshot.state === "success" ? "check" : "activity"} size={16} /><strong>开发流程</strong>
      <span className="development-summary-phase">{snapshot.phase}</span>
      <button type="button" className="sv-btn" onClick={openDevelopmentTask}>任务详情</button>
      <button type="button" className="sv-icon-btn" aria-label={collapsed ? "展开开发流程" : "收起开发流程"} aria-expanded={!collapsed} onClick={() => setCollapsed(v => !v)}><Icon name="chevronDown" className={collapsed ? "" : "rotate-180"} size={16} /></button>
    </header>
    {!collapsed && <>
      <DevelopmentFlowSteps snapshot={snapshot} />
      <div className="development-summary-body">
        <TaskFeedback active={running} compact label={snapshot.phase} detail={snapshot.detail || undefined} startedAt={snapshot.startedAt ?? undefined} operationKey={snapshot.operationId ?? undefined} cancelling={snapshot.state === "cancelling"} />
        {!running && <p role="status">{snapshot.detail || snapshot.phase}</p>}
        {snapshot.state === "failed" && <p className="development-retry-note">修正问题后可重试。准备步骤会重新执行，已运行服务经核验后复用。</p>}
      </div>
      <footer><span>{running ? "可收起并切换页面，任务继续执行。" : "任务记录与原始结果已保留。"}</span><DevelopmentFlowActions snapshot={snapshot} /></footer>
    </>}
  </section>;
}
