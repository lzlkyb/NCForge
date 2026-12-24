// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WaitEvent } from "./release";

const mocks = vi.hoisted(() => ({
  handler: null as ((e: WaitEvent) => void) | null,
  unlisten: vi.fn(),
  cancel: vi.fn(async () => {}),
  toast: vi.fn(),
}));
vi.mock("./release", () => ({
  onReleaseWait: vi.fn(async (h: (e: WaitEvent) => void) => {
    mocks.handler = h;
    return mocks.unlisten;
  }),
  releaseWaitCancel: () => mocks.cancel(),
}));
vi.mock("./errorToast", () => ({ errorToast: mocks.toast }));

import { __resetReleaseWaitForTest, getReleaseWait, watchReleaseWait } from "./releaseWaitStore";
import { useReleaseWait } from "../hooks/useReleaseWait";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const event = (run: number, phase: WaitEvent["targets"][number]["phase"]): WaitEvent => ({
  run,
  elapsedMs: 1000,
  targets: [{ label: "主系统", phase, doneMs: null }],
  finished: false,
});

beforeEach(() => {
  __resetReleaseWaitForTest();
  mocks.handler = null;
  mocks.unlisten.mockClear();
  mocks.cancel.mockClear();
  mocks.toast.mockClear();
});
afterEach(() => __resetReleaseWaitForTest());

it("补丁页卸载再挂载后仍保留等待进度（切子页不丢横幅）", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  let root = createRoot(host);
  function Banner() {
    const { wait } = useReleaseWait();
    const target = wait?.targets[0];
    return target ? <span>{target.phase}</span> : null;
  }
  await act(async () => root.render(<Banner />));
  await act(async () => mocks.handler?.(event(1, "waiting")));
  expect(host.textContent).toBe("waiting");

  // 切到其他子页：补丁页整个卸载
  await act(async () => root.unmount());
  // 卸载期间后端继续推进度，全局监听还在接
  await act(async () => mocks.handler?.(event(1, "down")));
  expect(getReleaseWait()?.targets[0]?.phase).toBe("down");

  // 切回补丁页：读到的是最新进度，而不是从零开始
  root = createRoot(host);
  await act(async () => root.render(<Banner />));
  expect(host.textContent).toBe("down");
  await act(async () => root.unmount());
  host.remove();
});

it("只认轮次最大的事件，旧轮次的取消不盖掉新进度；监听只注册一次", async () => {
  const { onReleaseWait } = await import("./release");
  vi.mocked(onReleaseWait).mockClear();
  watchReleaseWait();
  watchReleaseWait();
  await Promise.resolve();
  expect(vi.mocked(onReleaseWait)).toHaveBeenCalledTimes(1);
  mocks.handler?.(event(2, "down"));
  mocks.handler?.(event(1, "cancelled"));
  expect(getReleaseWait()?.targets[0]?.phase).toBe("down");
  expect(mocks.unlisten).not.toHaveBeenCalled();
});
