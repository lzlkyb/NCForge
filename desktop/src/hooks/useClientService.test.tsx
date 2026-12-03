// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useClientService } from "./useClientService";
import { debugModeSessionStore } from "../lib/debugModeSession";
import type { LaunchConfig } from "../lib/launchConfigs";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({ clientStart: vi.fn(async () => "run-client"), clientStop: vi.fn(async () => "stopped" as const) }));

vi.mock("../lib/client", () => ({
  clientStatus: async () => ({ state: "stopped", runId: null, pid: null, heapMb: 1024, debugPort: null }),
  clientStart: mocks.clientStart,
  clientStop: mocks.clientStop,
  clientCommandLine: vi.fn(),
  clientRevealLog: vi.fn(),
}));

const debugConfig = (debug: boolean): LaunchConfig =>
  ({ id: "lc-c", name: "客户端调试", target: { kind: "client", heapMb: null, debug, projectRoot: null, compileBeforeStart: false } });

let host: HTMLDivElement, root: Root, queryClient: QueryClient;
let api: ReturnType<typeof useClientService>;

function Probe({ config }: { config: LaunchConfig | null }) {
  api = useClientService({ visible: false, appHidden: false, selectedConfig: config });
  return null;
}

async function mount(config: LaunchConfig | null) {
  await act(async () => {
    root.render(<QueryClientProvider client={queryClient}><Probe config={config} /></QueryClientProvider>);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  debugModeSessionStore.set({ middleware: null, client: null });
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  debugModeSessionStore.set({ middleware: null, client: null });
});

describe("客户端调试开关的生效解析", () => {
  /*
   * 回归钉（P1-1）：旧实现把「选中的配置说要调试」在选中那一刻同步进组件 state，
   * 切 tab 回来整棵卸载、state 重置为偏好值——下拉还显示「调试」配置，启动却不带
   *  JDWP。现在开关是渲染时解析的：重挂读到的是同一份模块级状态。
   */
  it("选中带调试的配置：偏好是关的也带 JDWP", async () => {
    await mount(debugConfig(true));
    expect(api.debugMode).toBe(true);
  });
  it("没选配置：按长期偏好", async () => {
    localStorage.setItem("ncforge-client-debug-mode", "1");
    await mount(null);
    expect(api.debugMode).toBe(true);
  });
  it("重挂后配置仍然赢（没有任何可丢的同步步骤）", async () => {
    await mount(debugConfig(true));
    await act(async () => root.unmount());
    root = createRoot(host);
    await mount(debugConfig(true));
    expect(api.debugMode).toBe(true);
  });
  it("手动勾选是本次会话的临时覆盖，压过配置", async () => {
    await mount(debugConfig(true));
    await act(async () => api.toggleDebugMode());
    expect(api.debugMode).toBe(false);
    // 同一选中态内保持覆盖；换了配置自动作废（见 debugModeSession 测试）
    await act(async () => root.render(<QueryClientProvider client={queryClient}><Probe config={debugConfig(true)} /></QueryClientProvider>));
    expect(api.debugMode).toBe(false);
  });
  it("手动勾选会把偏好一起落盘（不选配置时它就是偏好本身）", async () => {
    await mount(null);
    await act(async () => api.toggleDebugMode());
    expect(api.debugMode).toBe(true);
    expect(localStorage.getItem("ncforge-client-debug-mode")).toBe("1");
  });
});
