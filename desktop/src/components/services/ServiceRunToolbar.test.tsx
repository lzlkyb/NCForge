// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { ServiceRunToolbar } from "./ServiceRunToolbar";
import type { ServerStatus } from "../../lib/server";

describe("中间件端口冲突操作", () => {
  it("JVM准备中遇到第三方监听仍可停止本次启动", async () => {
    const host = document.createElement("div"), root = createRoot(host), stop = vi.fn();
    const status = { state: "starting", pid: 42, port: 80, portAddress: "127.0.0.1", portOwner: { pid: 99, name: "java.exe" }, portOwnedBySelf: false, debugPort: null } as ServerStatus;
    await act(async () => root.render(<ServiceRunToolbar source="middleware" status={status} busy={null} debugMode={false} onStart={vi.fn()} onStop={stop} onRestart={vi.fn()} onRetry={vi.fn()} debugAttached={false} debugBusy={false} onAttachDebug={vi.fn()} onDetachDebug={vi.fn()} />));
    expect(host.textContent).toContain("端口冲突");
    const button = [...host.querySelectorAll("button")].find(b => b.textContent === "停止启动");
    expect(button).toBeTruthy(); await act(async () => button!.click()); expect(stop).toHaveBeenCalledOnce();
    await act(async () => root.unmount());
  });

  // 启动中的那条 43px 横幅被删掉了（文案与副标题重复）；耗时必须还能看到，
  // 否则「卡了多久」这个信息就彻底消失了。
  it("启动中把耗时并进工具行，不再单独占一条横幅", async () => {
    const host = document.createElement("div"), root = createRoot(host);
    const status = { state: "starting", pid: null, port: 80, launchPhase: "正在准备启动", debugPort: null } as ServerStatus;
    await act(async () => root.render(<ServiceRunToolbar source="middleware" status={status} busy={null} debugMode={false} onStart={vi.fn()} onStop={vi.fn()} onRestart={vi.fn()} onRetry={vi.fn()} debugAttached={false} debugBusy={false} onAttachDebug={vi.fn()} onDetachDebug={vi.fn()} elapsedMs={4200} />));
    expect(host.querySelector(".sc-run-elapsed")?.textContent).toBe("已用 4 秒");
    expect(host.querySelector(".sc-feedback")).toBeNull();
    await act(async () => root.unmount());
  });
});
