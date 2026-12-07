import { toast } from "../components/ui/toast";
import { beginOperation, operationActive, type OperationHandle } from "./operations";
import { isNcTaskRunning } from "./ncTasks";
import { getSession, subscribe } from "./workspaceSession";
import { knownProjectRoots, targetProjectRoot } from "./projectRoots";
import { createSessionStore } from "./sessionStore";
import { developmentRuntime } from "./developmentFlowRuntime";
import { executeDevelopmentFlow, isDevelopmentCancelled, sameDevelopmentRoot, type DevelopmentExecution, type DevelopmentOptions, type DevelopmentOverrides } from "./developmentFlow";
import { developmentSteps, type DevelopmentStep } from "./developmentFlowSteps";

export interface DevelopmentSnapshot {
  state: "idle" | "running" | "cancelling" | "success" | "failed" | "cancelled";
  root: string | null;
  phase: string;
  detail: string;
  startedAt: number | null;
  operationId: number | null;
  prefsVersion: number;
  steps: DevelopmentStep[];
  endedAt: number | null;
  projects: { middleware: string; client: string | null } | null;
}
export const developmentFlowStore = createSessionStore<DevelopmentSnapshot>({
  state: "idle", root: null, phase: "", detail: "", startedAt: null, operationId: null, prefsVersion: 0,
  steps: [], endedAt: null, projects: null,
});
const changedListeners = new Set<() => void>();
export const subscribeDevelopmentChanged = (listener: () => void) => { changedListeners.add(listener); return () => { changedListeners.delete(listener); }; };
const notifyChanged = () => changedListeners.forEach((listener) => listener());
let flight: { execution: DevelopmentExecution; operation: OperationHandle } | null = null;
let retry: { id: number; root: string; run: () => Promise<void> } | null = null;
export const openDevelopmentTask = () => window.dispatchEvent(new Event("ncforge-development-open"));
export const isDevelopmentFlowRunning = () => flight !== null;
export const developmentControlsBusy = () => getSession().compiling || isNcTaskRunning() || ["service.start", "service.stop", "client.start", "client.stop", "service.kill"].some(operationActive);
export async function cancelDevelopmentFlow(reason?: string): Promise<void> {
  if (!flight) return;
  const owned = flight;
  developmentFlowStore.set({ state: "cancelling", phase: reason ?? "正在取消，等待当前步骤收尾" });
  try { await owned.execution.cancel(reason); }
  catch (error) {
    if (flight === owned) developmentFlowStore.set({ state: "running", phase: "取消请求失败，可重试或等待当前步骤结束", detail: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}
export function dismissDevelopmentResult(): void {
  if (!flight) { retry = null; developmentFlowStore.set({ state: "idle", phase: "", detail: "", operationId: null, steps: [], endedAt: null, projects: null }); }
}
export async function retryDevelopmentFlow(id: number): Promise<void> {
  const previous = retry;
  if (!previous || previous.id !== id || developmentFlowStore.get().state !== "failed") { toast("此任务已由后续流程替代，请查看当前开发任务", "info"); return; }
  if (!sameDevelopmentRoot(getSession().root, previous.root)) { toast("请先返回任务所属工作区再重试", "warning"); return; }
  // 重跑准备阶段而非盲信旧编译；已运行服务仍由执行器逐个核验身份后复用。
  await previous.run();
}
export async function runDevelopmentFlow(options: DevelopmentOptions, compileAll?: () => Promise<boolean>, overrides?: DevelopmentOverrides): Promise<void> {
  const session = getSession();
  const root = session.root;
  if (!root) { toast("先打开工程再开始开发", "warning"); return; }
  // v2 F15：目标工程（焦点文件所属工程）必须在导入清单里。
  // 清单外的目录不在 `resolve_safe_path` 的白名单内，编译/部署每一步都会被拒——
  // 与其跑到一半报「路径非法」，不如在起点说清楚，顺便挡住「删了工程还留着旧标签页」。
  const target = targetProjectRoot(session) ?? root;
  if (!knownProjectRoots(root).some((r) => sameDevelopmentRoot(r, target))) {
    toast("目标工程不在导入清单里，请重新导入后再开始开发", "warning");
    return;
  }
  if (flight || developmentControlsBusy()) { toast("已有编译、服务操作或开发流程在运行，请等待完成", "info"); return; }
  const frozenOptions = { ...options }, frozenOverrides = overrides ? structuredClone(overrides) : undefined;
  const operation = beginOperation({ key: "nc.development", label: "开始开发", scope: root, root, page: "files", panel: "svc", phase: "检查环境", cancel: () => cancelDevelopmentFlow(), retry: () => retryDevelopmentFlow(operation!.id) });
  if (!operation) return;
  retry = { id: operation.id, root, run: () => runDevelopmentFlow(frozenOptions, compileAll, frozenOverrides) };
  developmentFlowStore.set({ state: "running", root, phase: "检查环境", detail: "", startedAt: Date.now(), endedAt: null, operationId: operation.id, steps: developmentSteps(frozenOptions), projects: { middleware: frozenOverrides?.middleware?.projectRoot ?? root, client: frozenOptions.client ? frozenOverrides?.client?.projectRoot ?? root : null } });
  const execution = executeDevelopmentFlow(frozenOptions, developmentRuntime(root, compileAll, frozenOverrides), (phase) => {
    if (developmentFlowStore.get().state === "running") developmentFlowStore.set({ phase });
    operation.update({ phase });
  }, () => { if (sameDevelopmentRoot(getSession().root, root)) notifyChanged(); }, (id, state) => {
    developmentFlowStore.set({ steps: developmentFlowStore.get().steps.map(step => step.id === id ? { ...step, state } : step) });
  });
  flight = { execution, operation };
  // 执行活在会话中：切换底部标签不会取消编译；切工作区则立即阻止后续启动。
  let rootCancellationSent = false;
  const off = subscribe(() => {
    if (!rootCancellationSent && !sameDevelopmentRoot(getSession().root, root)) {
      rootCancellationSent = true;
      void cancelDevelopmentFlow("工程已切换，旧工程的后续步骤未执行").catch(() => {});
    }
  });
  try {
    const result = await execution.done;
    const name = (target: string) => target === "middleware" ? "中间件" : "客户端";
    const detail = [result.started.length ? `已启动${result.started.map(name).join("、")}` : "", result.reused.length ? `已复用${result.reused.map(name).join("、")}` : "", frozenOptions.autoAttach ? "调试器已附加" : "", "业务健康尚未验证"].filter(Boolean).join("；");
    operation.finish("success", detail);
    developmentFlowStore.set({ state: "success", phase: "开发流程已完成", detail, endedAt: Date.now() });
    if (sameDevelopmentRoot(getSession().root, root)) toast(detail, "success");
  } catch (error) {
    const cancelled = isDevelopmentCancelled(error), message = error instanceof Error ? error.message : String(error);
    const detail = `${message}${cancelled ? "；原有运行服务保留" : "；后续步骤未执行，已运行服务保留"}`;
    operation.finish(cancelled ? "cancelled" : "failed", detail);
    developmentFlowStore.set({ state: cancelled ? "cancelled" : "failed", phase: cancelled ? "开发流程已取消" : "开发流程未完成", detail, endedAt: Date.now(), steps: developmentFlowStore.get().steps.map(step => step.state === "running" || (step.state === "cancelled" && !cancelled) ? { ...step, state: cancelled ? "cancelled" : "failed" } : step) });
    if (sameDevelopmentRoot(getSession().root, root)) toast(detail, cancelled ? "info" : "error");
  } finally {
    off(); flight = null;
    if (sameDevelopmentRoot(getSession().root, root)) notifyChanged();
  }
}
