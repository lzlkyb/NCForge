// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ToastProvider, toast } from "../components/ui/toast";
import { useToastHistory } from "../components/ui/toastHistory";
import { SqlCompletionMemoryDrawer } from "../components/db/SqlCompletionMemoryDrawer";
import { MOTION } from "../lib/motion";

vi.mock("./useAutoAnimateRM", () => ({ useAutoAnimateRM: () => ({ current: null }) }));
vi.mock("./usePrefersReducedMotion", () => ({ usePrefersReducedMotion: () => false }));
vi.mock("../lib/appVisibility", () => ({ useAppHidden: () => false }));
vi.mock("../lib/dbStore", () => ({
  useConnOf: () => ({ id: "review", name: "review", url: "test", user: "NC" }),
  useConnRt: () => ({ currentSchema: "REVIEW" }),
}));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
function History() {
  const { records } = useToastHistory();
  return <output data-review-records>{JSON.stringify(records.map(({status,variant}) => ({status,variant})))}</output>;
}
const button = (text: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.trim() === text)!;
beforeEach(() => { vi.useFakeTimers(); localStorage.clear(); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); });

it("control: an active warning can upgrade to a persistent error", async () => {
  await act(async () => root.render(<ToastProvider><History /></ToastProvider>));
  await act(async () => toast.warning("warning", { key: "control" }));
  await act(async () => toast.error("critical", { key: "control" }));
  await act(async () => vi.advanceTimersByTime(5000));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("critical");
});

it("review: an error upgrading during the old warning exit must remain visible", async () => {
  await act(async () => root.render(<ToastProvider><History /></ToastProvider>));
  await act(async () => toast.warning("warning", { key: "race" }));
  await act(async () => vi.advanceTimersByTime(3500));
  expect(host.querySelector('.toast[data-exiting="true"]')).not.toBeNull();
  await act(async () => toast.error("critical", { key: "race" }));
  await act(async () => vi.advanceTimersByTime(MOTION.exit + 1));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("critical");
});

it("review: the second explicit SQL memory clear must offer a fresh undo", async () => {
  const usage = await import("../lib/sqlUsage"), { connectionKey } = await import("../lib/dbResultContext");
  const scope = usage.sqlUsageScope(connectionKey({ id: "review", name: "review", url: "test", user: "NC" } as never), "REVIEW");
  const key = usage.sqlUsageKey("orders");
  usage.recordSqlUsage(scope, key, "accept");
  await act(async () => root.render(<ToastProvider><SqlCompletionMemoryDrawer connId="review" onClose={() => {}} /><History /></ToastProvider>));
  const clear = async () => {
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="清除当前 schema 补全记忆"]')!.click());
    await act(async () => button("确认清除").click());
  };
  await clear();
  expect(usage.usageSnapshot(scope)[key]).toBeUndefined();
  expect(button("撤销")).toBeDefined();
  await act(async () => button("撤销").click());
  expect(usage.usageSnapshot(scope)[key]).toBeDefined();
  await act(async () => vi.advanceTimersByTime(MOTION.exit + 1));
  await clear();
  expect(usage.usageSnapshot(scope)[key]).toBeUndefined();
  expect(button("撤销")).toBeDefined();
});
