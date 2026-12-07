import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { developmentFlowStore, retryDevelopmentFlow, type DevelopmentSnapshot } from "../../lib/developmentFlowSession";
import { registerCommands } from "../../lib/commandRegistry";
import { cancelOperation } from "../../lib/operations";
import { isImeComposing } from "../../lib/utils";
import { useSessionStore } from "../../lib/sessionStore";
import { TaskFeedback } from "../ui/TaskFeedback";
import { Icon } from "../ui/icon";
import { DevelopmentFlowActions, DevelopmentFlowSource, DevelopmentFlowSteps } from "./DevelopmentFlowDetails";
import "../../development-flow.css";

const labels = { idle: "开发任务", running: "开发进行中", cancelling: "开发取消中", success: "开发已完成", failed: "开发未完成", cancelled: "开发已取消" };
export function DevelopmentTaskEntry() {
  // 关闭时只订阅状态，逐阶段详情不会重绘标题栏入口。
  const state = useSyncExternalStore(developmentFlowStore.subscribe, () => developmentFlowStore.get().state);
  const [open, setOpen] = useState(false), id = useId();
  const trigger = useRef<HTMLButtonElement>(null), panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener("ncforge-development-open", show);
    const unregister = registerCommands([
      { id: "development.details", title: "开发任务：查看进度与结果", run: show },
      { id: "development.cancel", title: "开发任务：请求停止流程", enabled: () => developmentFlowStore.get().state === "running", run: () => { const id = developmentFlowStore.get().operationId; if (id !== null) void cancelOperation(id); } },
      { id: "development.retry", title: "开发任务：重试未完成流程", enabled: () => developmentFlowStore.get().state === "failed", run: () => { const id = developmentFlowStore.get().operationId; if (id !== null) void retryDevelopmentFlow(id); } },
    ]);
    return () => { window.removeEventListener("ncforge-development-open", show); unregister(); };
  }, []);
  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const outside = (e: PointerEvent) => { if (!panel.current?.contains(e.target as Node) && !trigger.current?.contains(e.target as Node)) setOpen(false); };
    // 重试成功会移除重试按钮并把焦点落到 body；此时 Escape 仍应关闭当前详情。
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && !isImeComposing(e) && (panel.current?.contains(document.activeElement) || document.activeElement === trigger.current || document.activeElement === document.body)) { e.preventDefault(); e.stopPropagation(); setOpen(false); trigger.current?.focus(); } };
    document.addEventListener("pointerdown", outside); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", key); };
  }, [open]);
  const close = () => { setOpen(false); trigger.current?.focus(); };
  return <>
    <button ref={trigger} type="button" className="development-task-entry" data-state={state} aria-label={labels[state]} aria-expanded={open} aria-controls={id} aria-haspopup="dialog" title="开发任务：跨页面查看进度与结果" onClick={() => setOpen(v => !v)}>
      <Icon name={state === "failed" ? "alertTriangle" : state === "success" ? "check" : "activity"} size={16} /><span>{labels[state]}</span>
    </button>
    {open && createPortal(<section ref={panel} id={id} className="development-task-panel ui-surface" role="dialog" aria-label="开发任务详情">
      <header><div><h2>开发任务</h2><p>进度与结果跨页面保留</p></div><button type="button" className="sv-icon-btn" aria-label="关闭开发任务详情" onClick={close}><Icon name="close" size={16} /></button></header>
      <TaskBody close={close} />
      <footer>仅确认实际步骤、进程与连接目标；业务健康需另行验证。</footer>
    </section>, document.body)}
  </>;
}
function TaskBody({ close }: { close: () => void }) {
  const snapshot = useSessionStore(developmentFlowStore);
  if (snapshot.state === "idle") return <div className="development-task-body"><p>暂无开发任务。在代码工具栏点击「开始开发」，可在这里查看真实进度。</p></div>;
  return <TaskDetails snapshot={snapshot} close={close} />;
}
function TaskDetails({ snapshot, close }: { snapshot: DevelopmentSnapshot; close: () => void }) {
  const running = snapshot.state === "running" || snapshot.state === "cancelling";
  return <div className="development-task-body" data-state={snapshot.state}>
    <h3>{snapshot.phase}</h3><DevelopmentFlowSource snapshot={snapshot} />
    <DevelopmentFlowSteps snapshot={snapshot} />
    <TaskFeedback active={running} compact label={snapshot.phase} detail={snapshot.detail || undefined} cancelling={snapshot.state === "cancelling"} startedAt={snapshot.startedAt ?? undefined} operationKey={snapshot.operationId ?? undefined} />
    {!running && <p className="development-task-result" role="status">{snapshot.detail}</p>}
    {snapshot.state === "failed" && <p className="development-retry-note">重试使用本次启动选项，重新核验工作区与准备步骤，并复用已运行服务。修改启动选项后请从「开始开发」发起新流程。</p>}
    <DevelopmentFlowActions snapshot={snapshot} onReveal={close} />
    {!running && <button type="button" className="sv-btn development-task-dismiss" onClick={close}>收起详情</button>}
  </div>;
}
