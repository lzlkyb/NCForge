// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { PanelTabs } from "./PanelTabs";
const visibility = vi.hoisted(() => ({ hidden: false }));
vi.mock("../../lib/appVisibility", () => ({ useAppHidden: () => visibility.hidden }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("reveals only the tab strip after layout, skips hidden views and cancels pending work", () => {
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => setTimeout(() => callback(0), 16));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const geometry = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const left = this.classList.contains("wb-ptabs") ? 0 : 120;
    return { left, right: left + 100, width: 100, top: 0, bottom: 30, height: 30 } as DOMRect;
  });
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const render = () => act(() => root.render(<PanelTabs tab="problems" onTab={() => {}} errors={0} paused={false} />));
  try {
    visibility.hidden = false; render();
    expect(geometry).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(16)); expect(geometry).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(16));
    expect(host.querySelector(".wb-ptabs")?.scrollLeft).toBe(120);
    expect(host.scrollLeft).toBe(0); geometry.mockClear();
    visibility.hidden = true; render(); act(() => vi.advanceTimersByTime(64));
    expect(geometry).not.toHaveBeenCalled();
    visibility.hidden = false; render(); act(() => root.unmount());
    act(() => vi.advanceTimersByTime(64)); expect(geometry).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    act(() => root.unmount()); host.remove(); visibility.hidden = false;
    vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
  }
});
