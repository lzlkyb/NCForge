// @vitest-environment jsdom
import { act, Profiler } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DevelopmentTaskEntry } from "./DevelopmentTaskEntry";
import { DevelopmentFlowSummary } from "./DevelopmentFlowSummary";
import { developmentFlowStore, openDevelopmentTask, type DevelopmentSnapshot } from "../../lib/developmentFlowSession";
import { setSession } from "../../lib/workspaceSession";

vi.mock("../../lib/developmentFlowRuntime", () => ({ developmentRuntime: vi.fn() }));
vi.mock("../../lib/ncTasks", () => ({ isNcTaskRunning: () => false }));
vi.mock("../../lib/servicePanel", () => ({ openServicePanel: vi.fn() }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const initial: DevelopmentSnapshot = { state: "failed", root: "D:/workspace", phase: "开发流程未完成", detail: "投送目标不可写；后续步骤未执行，已运行服务保留", startedAt: 1, endedAt: 2, operationId: 91, prefsVersion: 0, projects: { middleware: "D:/workspace", client: "D:/client" }, steps: [
  { id: "check", label: "检查服务与工作区", state: "success" }, { id: "deploy", label: "投送元数据", state: "failed" }, { id: "middleware", label: "启动或复用中间件", state: "pending" },
] };
let root: Root, host: HTMLDivElement;
beforeEach(() => {
  setSession({ root: "D:/workspace" }); developmentFlowStore.set({ ...initial });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ""; });
const button = (label: string) => document.querySelector<HTMLButtonElement>('[aria-label="' + label + '"]')!;

it("failure stays findable after collapse and remount, with real steps and project provenance", async () => {
  await act(async () => root.render(<><DevelopmentTaskEntry /><DevelopmentFlowSummary /></>));
  await act(async () => button("收起开发流程").click());
  expect(host.querySelector(".development-stage-list")).toBeNull();
  await act(async () => button("开发未完成").click());
  const panel = document.querySelector('[role="dialog"]')!;
  expect(panel.textContent).toContain("投送目标不可写"); expect(panel.textContent).toContain("D:/client");
  expect(panel.querySelectorAll('li[data-state="success"]')).toHaveLength(1);
  expect(panel.querySelectorAll('li[data-state="pending"]')).toHaveLength(1);
  await act(async () => root.render(<DevelopmentTaskEntry />));
  await act(async () => button("关闭开发任务详情").click());
  await act(async () => openDevelopmentTask());
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("任务记录");
});

it("Escape closes the nonmodal panel and returns focus to its trigger", async () => {
  await act(async () => root.render(<DevelopmentTaskEntry />));
  await act(async () => button("开发未完成").click());
  expect(document.activeElement).toBe(button("关闭开发任务详情"));
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(document.querySelector('[role="dialog"]')).toBeNull(); expect(document.activeElement).toBe(button("开发未完成"));
});

it("other workspaces can inspect provenance but cannot retry or open the wrong service logs", async () => {
  setSession({ root: "D:/other" });
  await act(async () => root.render(<><DevelopmentTaskEntry /><DevelopmentFlowSummary /></>));
  expect(host.querySelector(".development-summary")).toBeNull();
  await act(async () => openDevelopmentTask());
  const actions = [...document.querySelectorAll<HTMLButtonElement>(".development-task-actions button")];
  expect(actions).toHaveLength(2); expect(actions.every(action => action.disabled)).toBe(true);
  expect(document.querySelector(".development-source")?.textContent).toContain("D:/workspace");
});

it("Escape during Chinese input composition keeps task details open", async () => {
  await act(async () => root.render(<DevelopmentTaskEntry />));
  await act(async () => openDevelopmentTask());
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true })));
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  const legacy = new KeyboardEvent("keydown", { key: "Escape", bubbles: true });
  Object.defineProperty(legacy, "keyCode", { value: 229 });
  await act(async () => document.dispatchEvent(legacy));
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
});

it("Escape still closes after a successful retry removes the focused retry action", async () => {
  await act(async () => root.render(<DevelopmentTaskEntry />));
  await act(async () => openDevelopmentTask());
  const retry = [...document.querySelectorAll<HTMLButtonElement>(".development-task-actions button")].find(node => node.textContent?.includes("重试流程"))!;
  retry.focus();
  await act(async () => developmentFlowStore.set({ state: "success", detail: "真实完成" }));
  expect(document.activeElement).toBe(document.body);
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(document.querySelector('[role="dialog"]')).toBeNull(); expect(document.activeElement).toBe(button("开发已完成"));
});

it("closed entry ignores phase updates while cancellation remains visible and disabled until confirmation", async () => {
  const commits = vi.fn();
  developmentFlowStore.set({ state: "running", endedAt: null });
  await act(async () => root.render(<Profiler id="entry" onRender={commits}><DevelopmentTaskEntry /></Profiler>));
  const count = commits.mock.calls.length;
  await act(async () => developmentFlowStore.set({ phase: "正在核验客户端连接目标" }));
  expect(commits).toHaveBeenCalledTimes(count);
  await act(async () => openDevelopmentTask());
  await act(async () => developmentFlowStore.set({ state: "cancelling" }));
  const stop = [...document.querySelectorAll<HTMLButtonElement>(".development-task-actions button")].find(node => node.textContent === "等待取消确认…")!;
  expect(stop.disabled).toBe(true); expect(document.querySelector(".ui-task-message")?.textContent).toContain("等待任务确认");
  await act(async () => developmentFlowStore.set({ state: "cancelled", detail: "实际取消回执" }));
  expect(document.querySelector(".ui-task-feedback")).toBeNull(); expect(document.querySelector('[role="status"]')?.textContent).toBe("实际取消回执");
});
