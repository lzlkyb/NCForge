import type { DevelopmentOptions } from "./developmentFlow";

export type DevelopmentStepId = "check" | "compile" | "deploy" | "middleware" | "connection" | "client" | "debugMiddleware" | "debugClient";
export type DevelopmentStepState = "pending" | "running" | "success" | "failed" | "cancelled";
export interface DevelopmentStep { id: DevelopmentStepId; label: string; state: DevelopmentStepState; }
export type DevelopmentStepListener = (id: DevelopmentStepId, state: DevelopmentStepState) => void;

/** 只列本次实际选择的步骤；未选择的准备工作不能被画成已完成。 */
export function developmentSteps(options: DevelopmentOptions): DevelopmentStep[] {
  const steps: [DevelopmentStepId, string][] = [["check", "检查服务与工作区"]];
  if (options.compile) steps.push(["compile", "编译工程"]);
  if (options.deploy) steps.push(["deploy", "投送元数据"]);
  steps.push(["middleware", "启动或复用中间件"]);
  if (options.client) steps.push(["connection", "核验客户端连接目标"], ["client", "启动或复用客户端"]);
  if (options.autoAttach) {
    steps.push(["debugMiddleware", "附加中间件调试器"]);
    if (options.client) steps.push(["debugClient", "附加客户端调试器"]);
  }
  return steps.map(([id, label]) => ({ id, label, state: "pending" }));
}
