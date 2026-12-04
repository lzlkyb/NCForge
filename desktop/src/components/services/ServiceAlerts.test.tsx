// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ServiceAlerts } from "./ServiceAlerts";
import type { ServerStatus } from "../../lib/server";
import type { HotswapReport, HotswapStatus } from "../../lib/hotswap";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const report = (target: "server" | "client", state: "failed" | "partial" = "failed"): HotswapReport => ({
  state, atMs: 1, requested: 2, redefined: [], notLoaded: [], code: "unsupported", message: null, elapsedMs: 0,
  requestedNames: [], target,
  shadowed: state === "partial" ? [{ name: "a.Foo", loader: "app", source: "D:/w/out" }] : [],
});

const hotswap = (staleReport: HotswapReport): HotswapStatus => ({
  enabled: true, auto: true, agentOnline: true, agentAttached: true, stale: true, pending: 0, pendingClasses: [],
  last: null, staleReport, client: { running: true, agentOnline: true, agentAttached: true, stale: true },
});

const running = { state: "running", projectRoot: "D:/w", portOwner: null, port: 80 } as unknown as ServerStatus;

async function show(props: Partial<Parameters<typeof ServiceAlerts>[0]>) {
  await act(async () => root.render(
    <ServiceAlerts status={running} busy={false} onKill={vi.fn()} onNavigate={vi.fn()} {...props} />,
  ));
}
const restartButton = () => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.startsWith("重启"));

describe("服务页告警条的重启按钮", () => {
  it("客户端页：客户端热替换失败给「重启客户端」，点击触发回调", async () => {
    const onRestart = vi.fn();
    await show({ source: "client", clientRunning: true, hotswap: hotswap(report("client")), onRestart });
    expect(restartButton()?.textContent).toBe("重启客户端");
    await act(async () => restartButton()!.click());
    expect(onRestart).toHaveBeenCalledTimes(1);
  });

  it("客户端页：客户端被遮挡也给「重启客户端」", async () => {
    await show({ source: "client", clientRunning: true, hotswap: hotswap(report("client", "partial")), onRestart: vi.fn() });
    expect(restartButton()?.textContent).toBe("重启客户端");
  });

  it("客户端页：过时报告属于中间件时不讲", async () => {
    await show({ source: "client", clientRunning: true, hotswap: hotswap(report("server")), onRestart: vi.fn() });
    expect(host.querySelector(".sv-alert")).toBeNull();
  });

  it("客户端页：客户端没在运行时不讲", async () => {
    await show({ source: "client", clientRunning: false, hotswap: hotswap(report("client")), onRestart: vi.fn() });
    expect(host.querySelector(".sv-alert")).toBeNull();
  });

  it("中间件页：中间件失败给「重启服务」，客户端的失败不讲", async () => {
    await show({ hotswap: hotswap(report("server")), onRestart: vi.fn() });
    expect(restartButton()?.textContent).toBe("重启服务");
    await show({ hotswap: hotswap(report("client")), onRestart: vi.fn() });
    expect(host.querySelector(".sv-alert")).toBeNull();
  });

  it("客户端页不讲端口占用，也不讲还没选工程", async () => {
    const status = { state: "running", projectRoot: "", portOwner: { name: "java.exe", pid: 9 }, portOwnedBySelf: false, port: 80 } as unknown as ServerStatus;
    await show({ status, source: "client", clientRunning: true });
    expect(host.textContent).toBe("");
    await show({ status });
    expect(host.textContent).toContain("占用");
    expect(host.textContent).toContain("还没选工程目录");
  });
});

describe("服务风险详情收起", () => {
  const collapsed = () => host.querySelector<HTMLButtonElement>('button[aria-expanded="false"]');
  const expanded = () => host.querySelector<HTMLButtonElement>('button[aria-expanded="true"]');
  const collapse = async () => { await act(async () => expanded()!.click()); };

  it("热替换详情可收起，仍保留风险和重启入口，同一轮询不会展开", async () => {
    const props = { workspaceRoot: "D:/disclosure/hotswap", hotswap: hotswap(report("server")), onRestart: vi.fn() };
    await show(props);
    await collapse();
    expect(host.textContent).toContain("运行中的代码不是最新");
    expect(host.querySelector<HTMLElement>(".sv-alert-detail")?.hidden).toBe(true);
    expect(restartButton()?.textContent).toBe("重启服务");
    await show({ ...props, hotswap: hotswap({ ...report("server") }) });
    expect(collapsed()).toBeDefined();
    expect(expanded()).toBeNull();
    await act(async () => collapsed()!.click());
    expect(host.querySelector<HTMLElement>(".sv-alert-detail")?.hidden).toBe(false);
    expect(host.textContent).toContain("只能改方法体");
  });

  it("页面卸载重挂载保留收起记忆，新的事件与服务轮次重新展开", async () => {
    const props = { workspaceRoot: "D:/disclosure/remount", hotswap: hotswap(report("server")), status: { ...running, runId: "run-one" } };
    await show(props); await collapse();
    await act(async () => root.render(null));
    await show(props);
    expect(expanded()).toBeNull();
    await show({ ...props, hotswap: hotswap({ ...report("server"), atMs: 2 }) });
    expect(expanded()).not.toBeNull();
    await collapse();
    await show({ ...props, hotswap: hotswap({ ...report("server"), atMs: 2 }), status: { ...running, runId: "run-two" } });
    expect(expanded()).not.toBeNull();
  });

  it("端口风险按工作区和进程隔离，恢复后相同冲突再次出现会展开", async () => {
    const status = { ...running, portOwnedBySelf: false, portOwner: { pid: 10, name: "java.exe" } };
    const props = { workspaceRoot: "D:/disclosure/port", status };
    await show(props); await collapse();
    expect(host.textContent).toContain("端口 80");
    expect(host.textContent).toContain("结束该进程");
    await show({ ...props, workspaceRoot: "D:/disclosure/another" });
    expect(expanded()).not.toBeNull();
    await show(props);
    expect(expanded()).toBeNull();
    await show({ ...props, status: { ...status, portOwner: { pid: 11, name: "java.exe" } } });
    expect(expanded()).not.toBeNull();
    await collapse();
    await show({ ...props, status: { ...status, portOwner: null } });
    await show({ ...props, status: { ...status, portOwner: { pid: 11, name: "java.exe" } } });
    expect(expanded()).not.toBeNull();
  });

  it("缺少工程收起后保留警示，选过工程后再次缺失重新展开", async () => {
    const props = { workspaceRoot: "D:/disclosure/project", status: { ...running, projectRoot: null } };
    await show(props); await collapse();
    expect(host.textContent).toContain("未选工程：代码改动不会生效");
    expect(host.textContent).toContain("去选工程");
    await show({ ...props, status: running });
    await show(props);
    expect(expanded()).not.toBeNull();
  });

  it("客户端新一轮运行不沿用上一轮收起状态", async () => {
    const props = { source: "client" as const, workspaceRoot: "D:/disclosure/client", clientRunning: true, clientRunId: "client-one", hotswap: hotswap(report("client")) };
    await show(props); await collapse();
    await show({ ...props, clientRunId: "client-two" });
    expect(expanded()).not.toBeNull();
  });

  it("临时缺少轮询数据不当作恢复，已确认恢复后相同错误再次出现重新展开", async () => {
    const props = { workspaceRoot: "D:/disclosure/recovery", hotswap: hotswap(report("server")) };
    await show(props); await collapse();
    await show({ ...props, hotswap: null });
    await show(props);
    expect(expanded()).toBeNull();
    await show({ ...props, hotswap: { ...props.hotswap, stale: false } });
    await show(props);
    expect(expanded()).not.toBeNull();
  });

  it("已收起详情仍可通过 aria-controls 找回，忙时处理按钮保持禁用", async () => {
    await show({ workspaceRoot: "D:/disclosure/aria", hotswap: hotswap(report("server")), busy: true, onRestart: vi.fn() });
    await collapse();
    const control = collapsed()!;
    const detail = document.getElementById(control.getAttribute("aria-controls")!)!;
    expect(detail.hidden).toBe(true);
    expect(restartButton()?.disabled).toBe(true);
    expect(control.disabled).toBe(false);
  });
});
