// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ error: vi.fn(), getWindow: vi.fn() }));
vi.mock("../ui/toast", () => ({ toast: { error: mocks.error } }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: mocks.getWindow }));
import { TitleBarControls } from "./TitleBarControls";
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement;
const click = (label: string) => act(() => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click());
beforeEach(() => {
  mocks.error.mockReset(); mocks.getWindow.mockReset();
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
const mount = () => act(() => root.render(<TitleBarControls />));
const windowApi = (overrides: Record<string, unknown> = {}) => ({
  isMaximized: vi.fn().mockResolvedValue(false), onResized: vi.fn().mockResolvedValue(() => {}),
  minimize: vi.fn().mockResolvedValue(undefined), toggleMaximize: vi.fn().mockResolvedValue(undefined), close: vi.fn().mockResolvedValue(undefined),
  ...overrides,
});
it.each([["最小化", "minimize"], ["最大化", "toggleMaximize"], ["退出", "close"]])("%s 的异步失败显示错误", async (label, method) => {
  const win = windowApi({ [method]: vi.fn().mockRejectedValue(new Error("denied")) });
  mocks.getWindow.mockReturnValue(win); await mount(); await click(label);
  expect(mocks.error).toHaveBeenCalledWith(expect.stringContaining("失败"));
});
it("同步抛错也显示错误；非 Tauri dev 点击保持安静", async () => {
  const win = windowApi({ minimize: vi.fn(() => { throw new Error("denied"); }) });
  mocks.getWindow.mockReturnValue(win); await mount(); await click("最小化");
  expect(mocks.error).toHaveBeenCalledOnce();
  mocks.error.mockReset(); mocks.getWindow.mockImplementation(() => { throw new Error("not tauri"); });
  await click("退出"); expect(mocks.error).not.toHaveBeenCalled();
});

it("一批拖动尺寸事件只有最后一次查询能更新按钮", async () => {
  vi.useFakeTimers();
  try {
    let resize!: () => void;
    const win = windowApi({
      isMaximized: vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true),
      onResized: vi.fn(async (listener: () => void) => { resize = listener; return () => {}; }),
    });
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
