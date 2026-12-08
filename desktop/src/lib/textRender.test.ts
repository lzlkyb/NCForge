// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyTextRenderQuality, bootstrapTextRenderQuality } from "./textRender";
import { invoke } from "./tauri";
vi.mock("./tauri", () => ({ invoke: vi.fn() }));
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); localStorage.clear(); applyTextRenderQuality(null); });

it("缓存命中后探测临时失败，不把已知的退化字体翻回去", async () => {
  localStorage.setItem("ncforge.textRender.v1", JSON.stringify({ fontSmoothing: false, remoteSession: true }));
  vi.mocked(invoke).mockRejectedValueOnce(new Error("IPC unavailable"));
  await bootstrapTextRenderQuality();
  expect(document.documentElement.dataset.textRender).toBe("grayscale");
});

it("首次探测未完成也不阻塞首帧，完成后再应用字体策略", async () => {
  let resolve!: (value: { fontSmoothing: boolean; remoteSession: boolean }) => void;
  vi.mocked(invoke).mockReturnValueOnce(new Promise((done) => { resolve = done; }));

  // 必须同步返回 void：main 的 await 不能拿到一个等待 IPC 的 Promise。
  // 已还原旧 400ms 等待实现验证：只有本例在此断言变红，其余用例保持通过。
  const result = bootstrapTextRenderQuality();
  expect(result).toBeUndefined();
  expect(document.documentElement.dataset.textRender).toBeUndefined();
  expect(resolve).toBeTypeOf("function");

  resolve({ fontSmoothing: false, remoteSession: true });
  await vi.waitFor(() => expect(document.documentElement.dataset.textRender).toBe("grayscale"));
});

describe("applyTextRenderQuality", () => {
  it("系统关了字体平滑时切雅黑", () => {
    applyTextRenderQuality({ fontSmoothing: false, remoteSession: true });
    expect(document.documentElement.dataset.textRender).toBe("grayscale");
  });

  it("平滑开启时保持默认字体（即使处于远程会话）", () => {
    // RDP 但客户端勾了「字体平滑」：渲染是好的，不该改字体。
    applyTextRenderQuality({ fontSmoothing: true, remoteSession: true });
    expect(document.documentElement.dataset.textRender).toBeUndefined();
  });

  it("读不到时保持默认字体——未知不等于关闭", () => {
    applyTextRenderQuality({ fontSmoothing: null, remoteSession: null });
    expect(document.documentElement.dataset.textRender).toBeUndefined();
    applyTextRenderQuality(null);
    expect(document.documentElement.dataset.textRender).toBeUndefined();
  });

  it("从退化状态回到正常时清掉标记", () => {
    applyTextRenderQuality({ fontSmoothing: false, remoteSession: null });
    expect(document.documentElement.dataset.textRender).toBe("grayscale");
    applyTextRenderQuality({ fontSmoothing: true, remoteSession: null });
    expect(document.documentElement.dataset.textRender).toBeUndefined();
  });
});
