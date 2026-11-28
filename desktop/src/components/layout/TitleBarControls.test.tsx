// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getWindow: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: mocks.getWindow }));
import { TitleBarControls } from "./TitleBarControls";
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement;
beforeEach(() => {
  mocks.getWindow.mockReset();
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
it("一批拖动尺寸事件只有最后一次查询能更新按钮", async () => {
  vi.useFakeTimers();
  try {
    let resize!: () => void;
    const win = {
      isMaximized: vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true),
      onResized: vi.fn(async (listener: () => void) => { resize = listener; return () => {}; }),
    };
    mocks.getWindow.mockReturnValue(win);
    await act(async () => root.render(<TitleBarControls />));
    await act(async () => {
      for (let i = 0; i < 20; i++) resize();
      expect(win.isMaximized).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(80);
    });
    expect(win.isMaximized).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[aria-label="还原"]')).not.toBeNull();
  } finally { vi.useRealTimers(); }
});
