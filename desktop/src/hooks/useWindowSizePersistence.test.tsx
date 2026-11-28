// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WINDOW_SIZE_KEY } from "../lib/windowState";
import { useWindowSizePersistence } from "./useWindowSizePersistence";

const api = vi.hoisted(() => ({
  isMaximized: vi.fn(async () => false),
  isMinimized: vi.fn(async () => false),
  onResized: vi.fn(),
  setSize: vi.fn(async () => {}),
  center: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => api,
  currentMonitor: async () => ({
    scaleFactor: 2,
    size: { width: 2400, height: 1840 },
    workArea: { size: { width: 2000, height: 1440 } },
  }),
}));

let root: Root;
let host: HTMLDivElement;
let resize: (event: { payload: { toLogical: (scale: number) => { width: number; height: number } } }) => void;
const emit = (width: number, height: number) => resize({ payload: { toLogical: () => ({ width, height }) } });
function Probe() { useWindowSizePersistence(); return null; }

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.clearAllMocks();
  api.isMaximized.mockResolvedValue(false);
  api.isMinimized.mockResolvedValue(false);
  api.onResized.mockImplementation(async listener => { resize = listener; return () => {}; });
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("恢复窗口尺寸时按当前显示器工作区及 DPI 限制尺寸并重新居中", async () => {
  localStorage.setItem(WINDOW_SIZE_KEY, JSON.stringify({ width: 1300, height: 850 }));
  await act(async () => root.render(<Probe />));
  expect(api.setSize).toHaveBeenCalledWith(expect.objectContaining({ width: 968, height: 688 }));
  expect(api.center).toHaveBeenCalledOnce();
});

it("拖动结束才查询窗口状态，并保留最大化和最小化前的尺寸", async () => {
  await act(async () => root.render(<Probe />));
  for (let width = 700; width <= 750; width++) emit(width, 700);
  await vi.advanceTimersByTimeAsync(399);
  expect(api.isMaximized).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(api.isMaximized).toHaveBeenCalledOnce();
  const saved = JSON.stringify({ width: 750, height: 700 });
  expect(localStorage.getItem(WINDOW_SIZE_KEY)).toBe(saved);
  api.isMaximized.mockResolvedValueOnce(true);
  emit(1900, 1000);
  await vi.advanceTimersByTimeAsync(400);
  api.isMinimized.mockResolvedValueOnce(true);
  emit(900, 750);
  await vi.advanceTimersByTimeAsync(400);
  expect(localStorage.getItem(WINDOW_SIZE_KEY)).toBe(saved);
});
