import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pollSearchIndex } from "./pollSearchIndex";
const visibility = vi.hoisted(() => ({ hidden: false, listeners: new Set<() => void>() }));
vi.mock("./appVisibility", () => ({ isAppHidden: () => visibility.hidden, subscribeAppVisibility: (fn: () => void) => {
  visibility.listeners.add(fn); return () => visibility.listeners.delete(fn);
} }));
beforeEach(() => { vi.useFakeTimers(); visibility.hidden = false; visibility.listeners.clear(); });
afterEach(() => vi.useRealTimers());
const hide = (hidden: boolean) => { visibility.hidden = hidden; visibility.listeners.forEach(fn => fn()); };

it("隐藏时不查询、不消耗重试次数，恢复后继续并清理订阅", async () => {
  hide(true);
  const read = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false), publish = vi.fn();
  pollSearchIndex(read, r => r, publish, vi.fn());
  await vi.advanceTimersByTimeAsync(200000); expect(read).not.toHaveBeenCalled();
  hide(false); await vi.advanceTimersByTimeAsync(0); expect(read).toHaveBeenCalledTimes(1);
  hide(true); await vi.advanceTimersByTimeAsync(200000); expect(read).toHaveBeenCalledTimes(1);
  hide(false); await vi.advanceTimersByTimeAsync(0); expect(read).toHaveBeenCalledTimes(2);
  expect(publish.mock.calls).toEqual([[true, true], [false, false]]);
  expect(visibility.listeners.size).toBe(0);
  hide(true); hide(false); await vi.advanceTimersByTimeAsync(10000); expect(read).toHaveBeenCalledTimes(2);
});
it("可见性切换不并发重发在飞请求，隐藏中取消也不复活", async () => {
  let resolve!: (value: boolean) => void;
  const read = vi.fn(() => new Promise<boolean>(r => { resolve = r; })), publish = vi.fn();
  const stop = pollSearchIndex(read, r => r, publish, vi.fn());
  hide(true); hide(false); expect(read).toHaveBeenCalledTimes(1);
  hide(true); resolve(true); await vi.advanceTimersByTimeAsync(10000);
  expect(read).toHaveBeenCalledTimes(1); stop();
  hide(false); await vi.advanceTimersByTimeAsync(10000);
  expect(read).toHaveBeenCalledTimes(1); expect(visibility.listeners.size).toBe(0);
});

it("只重试未就绪结果，就绪后停止", async () => {
  const read = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false), publish = vi.fn(), fail = vi.fn();
  const stop = pollSearchIndex(read, r => r, publish, fail);
  await vi.advanceTimersByTimeAsync(10000);
  expect(read).toHaveBeenCalledTimes(2);
  expect(publish.mock.calls).toEqual([[true, true], [false, false]]);
  expect(fail).not.toHaveBeenCalled(); stop();
});
it("未就绪也在有界重试后交回手动重试，不忙等", async () => {
  const read = vi.fn().mockResolvedValue(true), publish = vi.fn();
  pollSearchIndex(read, r => r, publish, vi.fn());
  await vi.advanceTimersByTimeAsync(200000);
  expect(read).toHaveBeenCalledTimes(30);
  expect(publish.mock.lastCall).toEqual([true, false]);
  expect(vi.getTimerCount()).toBe(0);
});
it("取消后忽略在飞结果并清理定时器", async () => {
  let resolve!: (value: boolean) => void;
  const read = vi.fn(() => new Promise<boolean>(r => { resolve = r; })), publish = vi.fn();
  const stop = pollSearchIndex(read, r => r, publish, vi.fn());
  stop(); resolve(true); await vi.advanceTimersByTimeAsync(10000);
  expect(publish).not.toHaveBeenCalled(); expect(read).toHaveBeenCalledTimes(1);
});
it("错误只通知一次，不循环重发失败请求", async () => {
  const error = new Error("IPC failed"), read = vi.fn().mockRejectedValue(error), fail = vi.fn();
  pollSearchIndex(read, () => true, vi.fn(), fail);
  await vi.advanceTimersByTimeAsync(10000);
  expect(read).toHaveBeenCalledTimes(1); expect(fail).toHaveBeenCalledWith(error);
});
