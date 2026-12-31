// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ServiceConsoleTabs, consoleRunKey, parseConsoleRunKey, type ConsoleRun } from "./ServiceConsoleTabs";
import { ServiceRunToolbar } from "./ServiceRunToolbar";
import { ServiceActionsBar } from "./ServiceActionsBar";
import type { ServerStatus } from "../../lib/server";
import type { ClientStatus } from "../../lib/client";

vi.mock("../../hooks/usePrefersReducedMotion", () => ({ usePrefersReducedMotion: () => true }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, container: HTMLDivElement, queryClient: QueryClient;
const middleware = { state: "running", pid: 42, port: 80, portAddress: "127.0.0.1", portOwnedBySelf: true, debugPort: 5005, runId: "run-2" } as ServerStatus;
const client = { state: "stopped", pid: null, port: 80, host: "127.0.0.1", debugPort: null, runId: "run-c1" } as ClientStatus;
const runs: ConsoleRun[] = [
  { source: "middleware", previous: false },
  { source: "middleware", previous: true },
  { source: "client", previous: false },
  { source: "client", previous: true },
];
const start = vi.fn(), stop = vi.fn(), details = vi.fn(), config = vi.fn(), deploy = vi.fn();

function Console() {
  const [active, setActive] = useState(consoleRunKey("middleware", false));
  const view = parseConsoleRunKey(active);
  return <>
    <ServiceRunToolbar source={view.source} status={view.previous ? null : view.source === "middleware" ? middleware : client} busy={null}
      readonly={view.previous} debugMode={false}
      onStart={() => start(view.source)} onStop={() => stop(view.source)} onRestart={vi.fn()} onRetry={vi.fn()}
      debugAttached={false} debugBusy={false} onAttachDebug={vi.fn()} onDetachDebug={vi.fn()}
      navigator={<ServiceConsoleTabs runs={runs} active={active} onActive={setActive}
        middleware={{ status: middleware, busy: null, failed: false }} client={{ status: client, busy: null, failed: false }} />}
      tools={<ServiceActionsBar configOpen={false} onToggleConfig={config} previewing={false} onCommandLine={vi.fn()} onRevealLog={vi.fn()}
        known failed={false} onRetryStatus={vi.fn()} onDetails={details} onDeploy={deploy} />} />
    <section id="sc-service-console" role="tabpanel" aria-labelledby={`sc-service-${view.source}${view.previous ? "-previous" : ""}`} />
  </>;
}

const click = async (element: Element) => act(async () => (element as HTMLButtonElement).click());
const selected = () => container.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')!;
beforeEach(async () => {
  vi.clearAllMocks();
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  await act(async () => root.render(<QueryClientProvider client={queryClient}><Console /></QueryClientProvider>));
});
afterEach(async () => { await act(async () => root.unmount()); queryClient.clear(); container.remove(); });

describe("console 页签", () => {
  it("本次与上次各占一个页签，状态只进 title 不占行宽", () => {
    const toolbar = container.querySelector(".sc-run-toolbar")!;
    expect(toolbar.querySelector('[role="tablist"]')?.getAttribute("aria-orientation")).toBe("horizontal");
    expect([...toolbar.querySelectorAll('[role="tab"]')].map(tab => tab.id)).toEqual([
      "sc-service-middleware", "sc-service-middleware-previous", "sc-service-client", "sc-service-client-previous",
    ]);
    expect(selected().id).toBe("sc-service-middleware");
    // 页签正文只有服务名，状态在 title 里——四个页签都写状态会把工具栏占满。
    expect(selected().textContent).toBe("中间件");
    expect(selected().getAttribute("title")).toContain("端口监听中");
    expect(container.querySelector("#sc-service-middleware-previous")?.textContent).toContain("上次");
    expect(container.querySelector("#sc-service-client")?.getAttribute("title")).toContain("连接 127.0.0.1:80");
  });

  it("方向键与首尾键在四个页签间循环，焦点跟随且只有选中项可 Tab 进入", async () => {
    selected().focus();
    for (const [key, id] of [["ArrowRight", "sc-service-middleware-previous"], ["ArrowRight", "sc-service-client"], ["ArrowLeft", "sc-service-middleware-previous"], ["End", "sc-service-client-previous"], ["Home", "sc-service-middleware"], ["ArrowUp", "sc-service-client-previous"]]) {
      await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
      expect(selected().id).toBe(id);
      expect(document.activeElement).toBe(selected());
      expect(selected().tabIndex).toBe(0);
      expect(container.querySelector('[role="tabpanel"]')?.getAttribute("aria-labelledby")).toBe(id);
    }
  });

  it("上次运行是只读视图：不出现启动/停止，也不显示当前运行状态", async () => {
    await click(container.querySelector("#sc-service-middleware-previous")!);
    expect(container.textContent).toContain("上次运行 · 仅供查看");
    expect([...container.querySelectorAll("button")].some(button => button.textContent === "停止")).toBe(false);
    expect([...container.querySelectorAll("button")].some(button => button.textContent === "启动服务")).toBe(false);
    expect(container.querySelector('[role="tabpanel"]')?.getAttribute("aria-labelledby")).toBe("sc-service-middleware-previous");
  });

  it("页签上的运行动作始终作用于该页签自己的服务", async () => {
    await click(container.querySelector("#sc-service-client")!);
    await click([...container.querySelectorAll("button")].find(button => button.textContent === "启动客户端")!);
    expect(start).toHaveBeenCalledWith("client");
    await click(container.querySelector("#sc-service-middleware")!);
    await click([...container.querySelectorAll("button")].find(button => button.textContent === "停止")!);
    expect(stop).toHaveBeenCalledWith("middleware");
  });

  it("低频工具在更多菜单中各保留一个入口且仍可执行", async () => {
    const trigger = container.querySelector('[aria-label="更多服务工具"]')!;
    for (const [label, action] of [["运行详情", details], ["启动设置", config], ["元数据投送", deploy]] as const) {
      await click(trigger);
      const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
      for (const name of ["运行详情", "启动设置", "启动命令行", "日志位置", "元数据投送", "NCC / BIP 报文解密"]) {
        expect(items.filter(item => item.textContent?.includes(name))).toHaveLength(1);
      }
      const item = items.find(item => item.textContent === label)!;
      item.focus(); await click(item);
      expect(action).toHaveBeenCalledOnce();
      expect(document.activeElement).toBe(trigger);
      expect(document.querySelector('[role="menu"]')).toBeNull();
    }
  });
});
