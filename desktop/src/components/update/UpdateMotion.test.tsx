// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { UpdateReadout } from "./UpdateReadout";
import { AVAILABLE_PROCESS, UpdateProcess } from "./UpdateProcess";

const mocks = vi.hoisted(() => ({
  hidden: false,
  update: { status: "downloading", progress: 0, progressIndeterminate: true, bytesPerSec: 0, downloadedBytes: 0, totalBytes: null as number | null },
}));
vi.mock("../../contexts/UpdateContext", () => ({ useUpdate: () => mocks.update, friendlyError: (message: string) => ({ friendly: message }) }));
vi.mock("../../lib/appVisibility", () => ({ useAppHidden: () => mocks.hidden }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement;
beforeEach(() => {
  vi.useFakeTimers(); mocks.hidden = false;
  mocks.update = { status: "downloading", progress: 0, progressIndeterminate: true, bytesPerSec: 0, downloadedBytes: 0, totalBytes: null };
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); });

it("one deadline detects missing download events and new progress clears the waiting state", async () => {
  await act(async () => root.render(<UpdateReadout />));
  expect(vi.getTimerCount()).toBe(1);
  await act(async () => vi.advanceTimersByTime(4001));
  expect(host.textContent).toContain("等待响应"); expect(vi.getTimerCount()).toBe(0);
  mocks.update.downloadedBytes = 64;
  await act(async () => root.render(<UpdateReadout />));
  expect(host.textContent).not.toContain("等待响应"); expect(vi.getTimerCount()).toBe(1);
});

it("unknown transfers use a static readout and hidden windows release the deadline", async () => {
  await act(async () => root.render(<UpdateReadout />));
  expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuetext")).toBe("总大小未知");
  expect(host.querySelector(".ur-sweep,.animate-spin")).toBeNull();
  mocks.hidden = true; await act(async () => root.render(<UpdateReadout />)); expect(vi.getTimerCount()).toBe(0);
  mocks.hidden = false; mocks.update.status = "ready";
  await act(async () => root.render(<UpdateReadout />));
  expect(host.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
  expect(host.querySelector(".ur-sweep,.animate-spin")).toBeNull(); expect(vi.getTimerCount()).toBe(0);
});

it("download progress shows the actual source and both elapsed phases", async () => {
  await act(async () => root.render(<UpdateProcess process={{ ...AVAILABLE_PROCESS, status: "downloading", updateSource: "Gitee 镜像", checkMs: 1500, downloadMs: null }} />));
  let line = host.querySelector(".update-source-line");
  expect(line?.textContent).toBe("来源 Gitee 镜像 · 清单 1.5s · 下载 计时中…");

  await act(async () => root.render(<UpdateProcess process={{ ...AVAILABLE_PROCESS, status: "downloading", updateSource: "GitHub 代理", checkMs: 6200, downloadMs: 9800 }} />));
  line = host.querySelector(".update-source-line");
  expect(line?.textContent).toContain("来源 GitHub 代理");
  expect(line?.textContent).toContain("清单 6.2s");
  expect(line?.textContent).toContain("下载 9.8s");

  // downloadMs 是下载结束后才推送的，随后状态立刻变 ready ⇒ 这一行必须在 ready 态留存，
  // 否则真实耗时永远读不到。
  await act(async () => root.render(<UpdateProcess process={{ ...AVAILABLE_PROCESS, status: "ready", updateSource: "GitHub 代理", checkMs: 6200, downloadMs: 9800 }} />));
  expect(host.querySelector(".update-source-line")?.textContent).toContain("下载 9.8s");

  // 缓存包恢复等路径没有 update:timing，不能硬渲染出「来源 连接中 · 清单 —」。
  await act(async () => root.render(<UpdateProcess process={{ ...AVAILABLE_PROCESS, status: "ready" }} />));
  expect(host.querySelector(".update-source-line")).toBeNull();

  // 命中缓存包（restore_package）会带 downloadMs=null 直接转 ready：不能一直挂「计时中」。
  await act(async () => root.render(<UpdateProcess process={{ ...AVAILABLE_PROCESS, status: "ready", updateSource: "Gitee 镜像", checkMs: 900, downloadMs: null }} />));
  expect(host.querySelector(".update-source-line")?.textContent).toContain("下载 沿用缓存");
});

it("checks have delayed visual feedback, while a ready or failed result is shown immediately", async () => {
  await act(async () => root.render(<UpdateProcess process={{ ...AVAILABLE_PROCESS, status: "checking" }} />));
  expect(host.querySelector(".ui-task-feedback")?.hasAttribute("data-visible")).toBe(false);
  await act(async () => vi.advanceTimersByTime(1200)); expect(host.querySelector(".ui-task-elapsed")?.textContent).toContain("1 秒");
  await act(async () => root.render(<UpdateProcess process={{ ...AVAILABLE_PROCESS, status: "ready" }} />));
  expect(host.textContent).toContain("更新包已下载并验证"); expect(host.querySelector(".ui-task-feedback")).toBeNull(); expect(vi.getTimerCount()).toBe(0);
  await act(async () => root.render(<UpdateProcess process={{ ...AVAILABLE_PROCESS, status: "error", error: "校验失败" }} />));
  expect(host.textContent).toContain("校验失败"); expect(host.textContent).toContain("查看错误详情");
});
