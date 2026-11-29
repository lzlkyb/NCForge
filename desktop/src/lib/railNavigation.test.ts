// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getSideOpen, setSideOpen } from "./layoutStore";
import { navigateRail, pageSideEffect } from "./railNavigation";

let original: boolean;
beforeEach(() => { original = getSideOpen(); });
afterEach(() => { vi.unstubAllGlobals(); setSideOpen(original); });

describe("主导航与侧栏偏好", () => {
  it("窄窗切页先展示正文，抽屉开合不覆盖宽窗停靠偏好", () => {
    setSideOpen(true);
    const media = { matches: true };
    vi.stubGlobal("matchMedia", () => media);
    expect(getSideOpen()).toBe(false);
    navigateRail("db", "db", vi.fn());
    expect(getSideOpen()).toBe(true);
    pageSideEffect("db", "settings");
    expect(getSideOpen()).toBe(false);
    media.matches = false;
    expect(getSideOpen()).toBe(true);
  });
  it("元数据自带组件清单，主导航不改变共享侧栏偏好", () => {
    setSideOpen(false);
    pageSideEffect("db", "meta");
    navigateRail("meta", "meta", vi.fn());
    expect(getSideOpen()).toBe(false);
  });
  it.each([true, false])("重复点击日志不改代码侧栏偏好 %s", (open) => {
    setSideOpen(open); const go = vi.fn();
    navigateRail("logs", "logs", go);
    expect(getSideOpen()).toBe(open); expect(go).not.toHaveBeenCalled();
  });
  it("进入日志并返回代码保留收起偏好", () => {
    setSideOpen(false); const go = vi.fn();
    navigateRail("files", "logs", go); navigateRail("logs", "files", go);
    expect(getSideOpen()).toBe(false);
    expect(go.mock.calls).toEqual([["logs"], ["files"]]);
  });
  it("打开其他工具仍展开其实际侧栏（切页副作用统一在 pageSideEffect）", () => {
    setSideOpen(false); const go = vi.fn();
    navigateRail("logs", "db", go);
    // navigateRail 只负责转发切页，侧栏开合由 App.navigate 里的 pageSideEffect 统一处理；
    // 两条入口（侧栏点击 / 命令面板 / Ctrl+1~N）共用这一份规则，不会分叉。
    expect(go).toHaveBeenCalledWith("db");
    pageSideEffect("logs", "db");
    expect(getSideOpen()).toBe(true);
  });
  it("重复点击代码继续切换可见资源侧栏", () => {
    setSideOpen(true); const go = vi.fn(); navigateRail("files", "files", go);
    expect(getSideOpen()).toBe(false); expect(go).not.toHaveBeenCalled();
  });
});
