// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { applyTextRenderQuality } from "./textRender";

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
