// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DbQueryStatus } from "./DbQueryFeedback";
import { DbQueryQueue, DbQueryTrack, DbQueryWaiting } from "./DbQueryMotion";
import { SqlExecutionFeedback } from "./SqlExecutionFeedback";
import { useQueryMotion } from "../../hooks/useQueryMotion";
import { beginOperation, cancelOperation, clearCompletedOperations, useOperationById, type OperationHandle } from "../../lib/operations";
vi.mock("../../lib/appVisibility", () => ({ useAppHidden: () => false }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: ReturnType<typeof createRoot>, task: OperationHandle;
function Feedback({ retained = false, active = true }: { retained?: boolean; active?: boolean }) {
  const operation = useOperationById(task.id);
  const motion = useQueryMotion(operation, retained, active);
  return <><DbQueryStatus operation={operation} settling={motion.settling} previousAt={retained ? 1 : undefined} sql="select * from TEST" />
    <DbQueryTrack operation={operation} settling={motion.settling} enabled={retained} />
    {!retained && operation?.endedAt === undefined && <DbQueryWaiting operation={operation} source="TEST" />}
    <output data-reveal={motion.reveal} />
  </>;
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  task = beginOperation({ key: "db.query-feedback-test", label: "查询", phase: "等待数据库返回", cancel: async () => {} })!;
});
afterEach(async () => {
  await act(async () => { task.finish("cancelled"); root.unmount(); }); host.remove();
  clearCompletedOperations(); vi.useRealTimers(); vi.unstubAllGlobals();
});
it("suppresses short-query loops and shows the retained-result rail only after the shared reveal threshold", async () => {
  await act(async () => root.render(<Feedback retained />));
  expect(host.querySelector(".dbq-track[data-running]")).toBeNull();
  await act(async () => vi.advanceTimersByTime(180));
  expect(host.querySelector(".dbq-track[data-running]")).not.toBeNull();
  expect(host.textContent).toContain("上次结果");
  expect(host.querySelector(".dbq-weave")).toBeNull();
});
it("stops motion on cancellation request and waits for the actual terminal outcome", async () => {
  await act(async () => root.render(<Feedback />));
  await act(async () => vi.advanceTimersByTime(1000));
  expect(host.querySelector(".dbq-weave")).not.toBeNull();
  await act(async () => cancelOperation(task.id));
  expect(host.querySelector(".dbq-weave")).toBeNull();
  expect(host.textContent).toContain("停止确认");
  await act(async () => task.finish("success"));
  expect(host.textContent).toContain("执行完成");
  expect(host.textContent).not.toContain("执行已停止");
});
it("reveals only a first result and never replays completion when opening an old result", async () => {
  await act(async () => root.render(<Feedback />));
  await act(async () => vi.advanceTimersByTime(200));
  await act(async () => task.finish("success"));
  expect(host.querySelector("output")?.getAttribute("data-reveal")).toBe("true");
  await act(async () => vi.advanceTimersByTime(450));
  expect(host.querySelector("output")?.getAttribute("data-reveal")).toBe("false");
  await act(async () => { root.unmount(); root = createRoot(host); root.render(<Feedback retained />); });
  expect(host.querySelector(".dbq-completion[data-animate]")).toBeNull();
});
it("does not reveal retained data again or replay a completion that happened offscreen", async () => {
  await act(async () => root.render(<Feedback retained />));
  await act(async () => vi.advanceTimersByTime(200));
  await act(async () => root.render(<Feedback retained active={false} />));
  await act(async () => task.finish("success"));
  await act(async () => root.render(<Feedback retained />));
  expect(host.querySelector("output")?.getAttribute("data-reveal")).toBe("false");
  expect(host.querySelector(".dbq-completion[data-animate]")).toBeNull();
});
it("query details close with Escape, restore focus, and do not cancel the query", async () => {
  await act(async () => root.render(<Feedback retained />));
  const trigger = host.querySelector<HTMLButtonElement>('[aria-label="本次查询详情"]')!;
  await act(async () => { trigger.focus(); trigger.click(); });
  expect(document.querySelector('[role="dialog"][aria-label="本次查询详情"]')).not.toBeNull();
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(document.activeElement).toBe(trigger);
  expect(host.textContent).not.toContain("停止确认");
  await act(async () => vi.advanceTimersByTime(200));
  expect(document.querySelector('[role="dialog"][aria-label="本次查询详情"]')).toBeNull();
});
it("keeps the actual terminal SQL task after the execution token is cleared", async () => {
  task.finish("cancelled");
  task = beginOperation({ key: "db.sql:feedback-terminal", label: "查询" })!;
  await act(async () => root.render(<SqlExecutionFeedback tabId="feedback-terminal" executionId={task.id} />));
  await act(async () => { task.finish("success"); root.render(<SqlExecutionFeedback tabId="feedback-terminal" />); });
  expect(host.textContent).toContain("执行完成");
});
it("shows a bounded real script window and calls completed items processed, not successful", async () => {
  const statements = Array.from({ length: 5000 }, (_, i) => ({ index: i + 1, sql: `select ${i}`, startLine: i + 1 }));
  await act(async () => root.render(<DbQueryQueue batch={{ id: 1, statements, completed: 2499, activeIndex: 2500, status: "running" }} />));
  expect(host.querySelectorAll("li")).toHaveLength(5);
  expect(host.textContent).toContain("已处理");
  expect(host.textContent).toContain("执行中");
  expect(host.textContent).not.toContain("成功");
});
