// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ToastProvider, toast } from "./toast";
import { useToastHistory } from "./toastHistory";
vi.mock("../../hooks/useAutoAnimateRM", () => ({ useAutoAnimateRM: () => ({ current: null }) }));
vi.mock("../../hooks/usePresence", () => ({ usePresence: (open: boolean) => ({ mounted: open, entered: open }) }));
vi.mock("../../lib/appVisibility", () => ({ useAppHidden: () => false }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
function History() {
  const { records, clearHistory } = useToastHistory();
  return <><button onClick={clearHistory}>测试清除历史</button><output data-history>{JSON.stringify(records.map(({ message, status, count }) => ({ message, status, count })))}</output></>;
}
async function fixture(run: (host: HTMLDivElement) => Promise<void>) {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  try { await act(async () => root.render(<ToastProvider><History /></ToastProvider>)); await run(host); }
  finally { await act(async () => root.unmount()); host.remove(); }
}
const button = (host: HTMLElement, label: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.includes(label))!;
const history = (host: HTMLElement) => JSON.parse(host.querySelector("[data-history]")!.textContent!);
it("同一事件正文和级别改变只更新一条，重复计数，不吞掉不同连接", () => fixture(async host => {
  await act(async () => {
    for (let i = 0; i < 10; i++) toast.error("连接失败", { event: { source: "db", object: "A", kind: "connect", round: "1" } });
    toast.info("正在重连", { event: { source: "db", object: "A", kind: "connect", round: "1" } });
    toast.error("连接失败", { event: { source: "db", object: "B", kind: "connect", round: "1" } });
  });
  expect(host.querySelectorAll(".toast")).toHaveLength(2);
  expect(history(host)).toMatchObject([{message:"正在重连",count:11},{message:"连接失败",count:1}]);
}));
it("关闭后同事件不复活，新轮次可提醒，历史保留关闭与解决的区别", () => fixture(async host => {
  await act(async () => toast.error("失败", {key:"job:1"}));
  await act(async () => host.querySelector<HTMLButtonElement>('.toast button[aria-label="关闭"]')!.click());
  await act(async () => toast.error("更新原因", {key:"job:1"}));
  expect(host.querySelectorAll(".toast")).toHaveLength(0);
  expect(history(host)).toMatchObject([{message:"更新原因",status:"dismissed",count:2}]);
  await act(async () => { toast.dismiss("job:1"); toast.error("新轮次失败", {key:"job:2"}); });
  expect(host.querySelectorAll(".toast")).toHaveLength(1);
  expect(history(host)).toMatchObject([{status:"resolved"},{status:"active"}]);
}));
it("51条错误可批量收起，无溢出残留，50条历史仍可找回", () => fixture(async host => {
  await act(async () => { for (let i=0;i<51;i++) toast.error("错误-"+i); });
  expect(host.textContent).toContain("另有 1 条通知超出保留上限");
  await act(async () => button(host,"收起全部").click());
  expect(host.querySelector('[aria-label="通知"]')?.textContent).toBe("");
  expect(history(host)).toHaveLength(50);
  expect(history(host).every((r: {status:string}) => r.status === "dismissed")).toBe(true);
}));
it("逐条关闭最后一条后也不残留溢出摘要", () => fixture(async host => {
  await act(async () => { for (let i=0;i<51;i++) toast.error("错误-"+i); });
  for(let i=0;i<50;i++) await act(async () => host.querySelector<HTMLButtonElement>('.toast button[aria-label="关闭"]')!.click());
  expect(host.querySelector('[aria-label="通知"]')?.textContent).toBe("");
}));
it("关闭抑制独立于50条展示历史和清除历史，显式恢复后才允许同key新提醒", () => fixture(async host => {
  await act(async () => toast.error("已读旧事件", {key:"closed-event"}));
  await act(async () => host.querySelector<HTMLButtonElement>('.toast button[aria-label="关闭"]')!.click());
  await act(async () => button(host,"测试清除历史").click());
  await act(async () => toast.error("已读旧事件", {key:"closed-event"}));
  expect(host.querySelectorAll(".toast")).toHaveLength(0);
  await act(async () => { for(let i=0;i<51;i++) toast.error("其它事件-"+i); });
  await act(async () => toast.error("已读旧事件", {key:"closed-event"}));
  expect(host.querySelector('[aria-label="通知"]')?.textContent).not.toContain("已读旧事件");
  await act(async () => {toast.dismiss("closed-event");toast.error("新提醒", {key:"closed-event"});});
  expect(host.querySelector('[aria-label="通知"]')?.textContent).toContain("新提醒");
}));
