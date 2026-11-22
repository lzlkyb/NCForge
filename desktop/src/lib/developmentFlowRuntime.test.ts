import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  serverStart: vi.fn(async (_debug: boolean, _options?: Record<string, unknown>) => "run-server"),
  clientStart: vi.fn(async (_debug: boolean, _options?: Record<string, unknown>) => "run-client"),
}));

vi.mock("./server", () => ({
  serverStart: mocks.serverStart,
  serverStatus: vi.fn(),
  serverStop: vi.fn(),
}));
vi.mock("./client", () => ({
  clientStart: mocks.clientStart,
  clientStatus: vi.fn(),
  clientStop: vi.fn(),
}));

import { developmentRuntime } from "./developmentFlowRuntime";
import type { DevelopmentOverrides } from "./developmentFlow";

describe("开发流程启动时的启动配置覆盖", () => {
  /*
   * 回归钉（P1-1）：覆盖值曾经只带堆与 web 名单，配置的 debug 在流程里被整条
   * 丢掉——「开始开发」起来的目标带不上 JDWP，自动附加调试器必然失败。
   */
  it("流程没勾调试、配置说要调试：启动仍带 JDWP", async () => {
    const rt = developmentRuntime("D:/ws", undefined, { middleware: { heapMb: 8192, hotwebs: ["ncchr"], debug: true }, client: { heapMb: 1024, debug: true } });
    await rt.start("middleware", false, "req-1");
    await rt.start("client", false, "req-2");
    expect(mocks.serverStart).toHaveBeenCalledWith(true, expect.objectContaining({ heapMb: 8192, hotwebs: ["ncchr"], skipDeploy: true, requestId: "req-1" }));
    expect(mocks.clientStart).toHaveBeenCalledWith(true, expect.objectContaining({ heapMb: 1024, requestId: "req-2" }));
  });
  it("流程勾了调试：配置跟不跟都带", async () => {
    const overrides: DevelopmentOverrides = { middleware: { heapMb: null, hotwebs: null, debug: false }, client: { heapMb: null, debug: false } };
    const rt = developmentRuntime("D:/ws", undefined, overrides);
    await rt.start("middleware", true, "req-3");
    expect(mocks.serverStart).toHaveBeenCalledWith(true, expect.objectContaining({ requestId: "req-3" }));
  });
  it("两边都没要调试：不带", async () => {
    const rt = developmentRuntime("D:/ws", undefined, { middleware: { heapMb: null, hotwebs: null, debug: false } });
    await rt.start("middleware", false, "req-4");
    expect(mocks.serverStart).toHaveBeenCalledWith(false, expect.objectContaining({ requestId: "req-4" }));
  });
  it("没选配置（覆盖值为 undefined）= 回归路径，只看流程自己的勾选", async () => {
    const rt = developmentRuntime("D:/ws", undefined, undefined);
    await rt.start("middleware", false, "req-5");
    await rt.start("client", true, "req-6");
    expect(mocks.serverStart).toHaveBeenCalledWith(false, expect.objectContaining({ requestId: "req-5" }));
    expect(mocks.clientStart).toHaveBeenCalledWith(true, expect.objectContaining({ requestId: "req-6" }));
  });
  it("覆盖值原样直穿：堆、名单与 debug 都不被流程改写", async () => {
    const rt = developmentRuntime("D:/ws", undefined, { middleware: { heapMb: 8192, hotwebs: ["ncchr"], debug: true } });
    await rt.start("middleware", false, "req-7");
    const calls = mocks.serverStart.mock.calls;
    const passed = calls[calls.length - 1][1] as Record<string, unknown>;
    expect(passed).toMatchObject({ heapMb: 8192, hotwebs: ["ncchr"], skipDeploy: true });
  });
});
