// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ probe: vi.fn(), hotwebs: vi.fn() }));
vi.mock("../../lib/server", () => ({ ncHomeProbe: mocks.probe, hotwebsProbe: mocks.hotwebs }));
vi.mock("../../lib/client", () => ({ clientHeapSet: vi.fn() }));
vi.mock("../../lib/operations", () => ({ beginOperation: vi.fn() }));
vi.mock("../../lib/switchWorkspace", () => ({ applyWorkspace: vi.fn() }));
vi.mock("../../lib/terminatePreflight", () => ({ ensureFilesSaved: vi.fn() }));
vi.mock("../../lib/settingsJump", () => ({ requestSettingsSection: vi.fn() }));
vi.mock("../ui/toast", () => ({ toast: vi.fn() }));
vi.mock("../ui/ConfirmDialog", () => ({ ConfirmDialog: () => null }));
vi.mock("./PathField", () => ({ PathField: () => null }));
vi.mock("./HeapField", () => ({ HeapField: () => null }));
vi.mock("./HotwebsField", () => ({ HotwebsField: () => null }));

import { ServiceConfig } from "./ServiceConfig";

let root: Root, host: HTMLDivElement, client: QueryClient;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.probe.mockReset();
  mocks.hotwebs.mockResolvedValue([]);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  client.clear();
  vi.unstubAllGlobals();
});
const render = () => act(() => root.render(
  <QueryClientProvider client={client}>
    <ServiceConfig status={null} running={false} clientStatus={null} clientRunning={false} onRefetch={vi.fn()} onRefetchClient={vi.fn()} />
  </QueryClientProvider>,
));
const homeValue = () => host.querySelector(".sv-cfg-v")!;

it("NC home 探测中显示检测中，不展示示例路径", () => {
  mocks.probe.mockReturnValue(new Promise(() => undefined));
  render();
  expect(homeValue().textContent).toContain("检测中");
  expect(homeValue().textContent).not.toContain("D:\\ncc\\1909home");
});

it("NC home 探测失败显示检测失败与配置不可用，不伪装成从未配置", async () => {
  mocks.probe.mockRejectedValue(new Error("未找到安装目录"));
  render();
  await act(async () => { await vi.waitFor(() => expect(client.getQueryState(["nc-home"])?.status).toBe("error")); });
  act(() => undefined);
  expect(homeValue().textContent).toContain("检测失败");
  expect(homeValue().textContent).not.toContain("未配置");
  expect(homeValue().textContent).not.toContain("D:\\ncc\\1909home");
  expect(host.querySelector(".sv-cfg-hint")?.textContent).toContain("配置不可用");
  expect(host.querySelector(".sv-alert")?.textContent).toContain("未找到安装目录");
});
