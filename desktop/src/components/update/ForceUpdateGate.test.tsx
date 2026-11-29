// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ForceUpdateGate } from "./ForceUpdateGate";

const state = {
  verdict: null as null | { mandatory: boolean; currentVersion: string; minSupportedVersion?: string; latestVersion?: string; message?: string },
  update: { version: "0.6.1" } as null | { version: string },
  status: "available" as string,
  progress: 0,
  error: null as string | null,
};
const calls = { download: vi.fn(), restart: vi.fn(), checkUpdate: vi.fn(), quit: vi.fn(), refresh: vi.fn() };

vi.mock("../../hooks/useForceUpdate", () => ({
  useForceUpdate: () => ({ verdict: state.verdict, checking: false, refresh: calls.refresh }),
}));
vi.mock("../../contexts/UpdateContext", () => ({
  useUpdate: () => ({
    status: state.status,
    update: state.update,
    progress: state.progress,
    progressIndeterminate: false,
    error: state.error,
    errorCode: null,
    checkForUpdate: calls.checkUpdate,
    downloadAndInstall: calls.download,
    restart: calls.restart,
  }),
  friendlyError: (raw: string) => ({ friendly: raw, raw }),
}));
vi.mock("../../lib/tauri", () => ({
  invoke: (cmd: string) => {
    if (cmd === "app_quit") { calls.quit(); return Promise.resolve(); }
    return Promise.resolve(null);
  },
}));
vi.mock("../../hooks/usePrefersReducedMotion", () => ({ usePrefersReducedMotion: () => true }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
const button = (text: string) =>
  [...document.querySelectorAll("button")].find((n) => n.textContent?.includes(text)) as HTMLButtonElement | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  state.verdict = null;
  state.update = { version: "0.6.1" };
  state.status = "available";
  state.progress = 0;
  state.error = null;
  root = createRoot(document.createElement("div"));
});
afterEach(async () => { await act(async () => root.unmount()); });

async function mount() {
  await act(async () => root.render(<ForceUpdateGate />));
}

const mandatory = {
  mandatory: true, currentVersion: "0.4.0", minSupportedVersion: "0.6.0",
  latestVersion: "0.6.1", message: "旧版本存在数据损坏风险",
};

describe("force update gate", () => {
  it("策略不强制时完全不渲染", async () => {
    state.verdict = { mandatory: false, currentVersion: "0.6.0" };
    await mount();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("强制时展示原因、当前版本与最低要求", async () => {
    state.verdict = mandatory;
    await mount();
    const text = document.body.textContent ?? "";
    expect(text).toContain("需要更新才能继续使用");
    expect(text).toContain("旧版本存在数据损坏风险");
    expect(text).toContain("v0.4.0");
    expect(text).toContain("v0.6.0");
    expect(button("立即更新到 v0.6.1")).toBeTruthy();
  });

  it("没有 message 时给一句默认说明，而不是空白", async () => {
    state.verdict = { ...mandatory, message: undefined };
    await mount();
    expect(document.body.textContent).toContain("当前版本不再受支持");
  });

  it("点主按钮发起下载", async () => {
    state.verdict = mandatory;
    await mount();
    await act(async () => button("立即更新")!.click());
    expect(calls.download).toHaveBeenCalledOnce();
  });

  it("尚未拿到更新信息时先触发检查，不让按钮空转", async () => {
    state.verdict = mandatory;
    state.update = null;
    await mount();
    expect(calls.checkUpdate).toHaveBeenCalled();
    expect(button("正在获取最新版本…")).toBeTruthy();
    expect(button("正在获取最新版本…")!.disabled).toBe(true);
  });

  it("下载完成后按钮变为重启安装", async () => {
    state.verdict = mandatory;
    state.status = "ready";
    await mount();
    await act(async () => button("重启并安装")!.click());
    expect(calls.restart).toHaveBeenCalledOnce();
  });

  it("下载中显示百分比进度且主按钮不可点", async () => {
    state.verdict = mandatory;
    state.status = "downloading";
    state.progress = 42;
    await mount();
    expect(document.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("42");
    expect(button("下载中 42%")!.disabled).toBe(true);
  });

  it("失败时展示友好文案并可重试", async () => {
    state.verdict = mandatory;
    state.status = "error";
    state.error = "更新包校验失败，已阻止安装，请重试";
    await mount();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("校验失败");
    await act(async () => button("重试")!.click());
    expect(calls.download).toHaveBeenCalledOnce();
  });

  it("退出应用走 app_quit，且按钮文案写明不保存", async () => {
    state.verdict = mandatory;
    await mount();
    const quit = button("退出应用")!;
    expect(quit.textContent).toContain("不保存");
    await act(async () => quit.click());
    expect(calls.quit).toHaveBeenCalledOnce();
  });

  it("Esc 与点遮罩都不能关闭（这是与普通弹窗唯一的区别）", async () => {
    state.verdict = mandatory;
    await mount();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    const overlay = document.querySelector(".ui-overlay") as HTMLElement;
    await act(async () => {
      overlay.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      overlay.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      overlay.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it("「重新检查」主动拉一次策略", async () => {
    state.verdict = mandatory;
    await mount();
    await act(async () => button("重新检查")!.click());
    expect(calls.refresh).toHaveBeenCalledOnce();
  });
});
