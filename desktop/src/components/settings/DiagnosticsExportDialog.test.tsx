// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
const collectDisplay = vi.hoisted(() => vi.fn());
vi.mock("../../lib/tauri", () => ({ invoke }));
vi.mock("../../lib/displayDiagnostics", () => ({ collectDisplayDiagnostics: collectDisplay }));
vi.mock("../ui/Modal", () => ({ Modal: ({ open, children }: { open: boolean; children: ReactNode }) => open ? <div role="dialog">{children}</div> : null }));
import { DiagnosticsExportDialog } from "./DiagnosticsExportDialog";
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement;
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find(node => node.textContent === label)!;
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
};
beforeEach(async () => {
  invoke.mockReset();
  collectDisplay.mockReset().mockResolvedValue({ captureStatus: "ok", devicePixelRatio: 1.25 });
  invoke.mockImplementation((command: string) => Promise.resolve(command === "diagnostics_preview"
    ? [{ path: "logs/app.log", label: "应用日志", bytes: 10, present: true },
      { path: "display.json", label: "显示环境", bytes: 0, present: true }]
    : "D:/diagnostics.zip"));
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<DiagnosticsExportDialog open onClose={() => {}} />));
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
it("导出时收集显示环境，取消勾选后不探测也不上报", async () => {
  expect(collectDisplay).not.toHaveBeenCalled();
  await act(async () => button("导出").click());
  expect(collectDisplay).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith("export_diagnostics", expect.objectContaining({
    ui: expect.objectContaining({ display: { captureStatus: "ok", devicePixelRatio: 1.25 } }),
    include: ["logs/app.log", "display.json"],
  }));
  await act(async () => root.render(<DiagnosticsExportDialog open={false} onClose={() => {}} />));
  await act(async () => root.render(<DiagnosticsExportDialog open onClose={() => {}} />));
  await act(async () => document.querySelector<HTMLInputElement>('input[aria-label="显示环境 display.json"]')!.click());
  await act(async () => button("导出").click());
  expect(collectDisplay).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenLastCalledWith("export_diagnostics", expect.objectContaining({
    ui: expect.objectContaining({ display: undefined }), include: ["logs/app.log"],
  }));
});

it("字体探测期间保持忙碌，重开后旧探测不得触发导出", async () => {
  const probe = deferred<{ captureStatus: string }>();
  collectDisplay.mockReturnValue(probe.promise);
  await act(async () => button("导出").click());
  expect(button("取消").disabled).toBe(true);
  expect(invoke.mock.calls.some(call => call[0] === "export_diagnostics")).toBe(false);
  await act(async () => root.render(<DiagnosticsExportDialog open={false} onClose={() => {}} />));
  await act(async () => root.render(<DiagnosticsExportDialog open onClose={() => {}} />));
  await act(async () => { probe.resolve({ captureStatus: "ok" }); await probe.promise; });
  expect(invoke.mock.calls.some(call => call[0] === "export_diagnostics")).toBe(false);
  expect(button("导出").disabled).toBe(false);
});

it("打开导出位置失败显示友好错误，并能重试同一路径", async () => {
  await act(async () => button("导出").click());
  expect(document.body.textContent).toContain("D:/diagnostics.zip");
  invoke.mockRejectedValueOnce(new Error("file manager unavailable"));
  await act(async () => button("打开所在位置").click());
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("无法打开导出位置");
  expect(document.body.textContent).toContain("可重试");
  await act(async () => button("重试打开位置").click());
  expect(invoke).toHaveBeenLastCalledWith("diagnostics_reveal", { path: "D:/diagnostics.zip" });
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.textContent).toContain("D:/diagnostics.zip");
});

it("关闭重开先清空旧清单，清点完成前不能导出旧项", async () => {
  const preview = deferred<{ path: string; label: string; bytes: number; present: boolean }[]>();
  invoke.mockImplementation((command: string) => command === "diagnostics_preview"
    ? preview.promise
    : Promise.resolve("D:/diagnostics.zip"));
  await act(async () => root.render(<DiagnosticsExportDialog open={false} onClose={() => {}} />));
  await act(async () => root.render(<DiagnosticsExportDialog open onClose={() => {}} />));
  expect(document.body.textContent).not.toContain("应用日志");
  expect(button("导出").disabled).toBe(true);
  await act(async () => {
    preview.resolve([{ path: "logs/new.log", label: "新日志", bytes: 10, present: true }]);
    await preview.promise;
  });
  expect(document.body.textContent).toContain("新日志");
  expect(button("导出").disabled).toBe(false);
});

it("打包期间不能关闭，旧会话导出结果不会覆盖重开后的页面", async () => {
  const oldExport = deferred<string>();
  let exports = 0;
  invoke.mockImplementation((command: string) => {
    if (command === "diagnostics_preview") {
      return Promise.resolve([{ path: "logs/app.log", label: "应用日志", bytes: 10, present: true }]);
    }
    if (command === "export_diagnostics") {
      exports++;
      return oldExport.promise;
    }
    return Promise.resolve("D:/new.zip");
  });
  await act(async () => button("导出").click());
  expect(button("取消").disabled).toBe(true);
  expect(button("导出").disabled).toBe(true);
  expect(button("导出").getAttribute("aria-busy")).toBe("true");

  await act(async () => root.render(<DiagnosticsExportDialog open={false} onClose={() => {}} />));
  await act(async () => root.render(<DiagnosticsExportDialog open onClose={() => {}} />));
  await act(async () => { oldExport.resolve("D:/old.zip"); await oldExport.promise; });
  expect(exports).toBe(1);
  expect(document.body.textContent).not.toContain("D:/old.zip");
  expect(button("导出").disabled).toBe(false);
});

it("关闭重开后，旧打开位置请求不得污染新会话", async () => {
  let rejectOld!: (reason: unknown) => void;
  let finishNew!: () => void;
  const oldReveal = new Promise<void>((_, reject) => { rejectOld = reject; });
  const newReveal = new Promise<void>((resolve) => { finishNew = resolve; });
  let exportCount = 0;
  invoke.mockImplementation((command: string, args?: { path?: string }) => {
    if (command === "diagnostics_preview") {
      return Promise.resolve([{ path: "logs/app.log", label: "应用日志", bytes: 10, present: true }]);
    }
    if (command === "export_diagnostics") {
      return Promise.resolve(exportCount++ === 0 ? "D:/old.zip" : "D:/new.zip");
    }
    if (command === "diagnostics_reveal") {
      return args?.path === "D:/old.zip" ? oldReveal : newReveal;
    }
    return Promise.reject(new Error(`unexpected ${command}`));
  });

  await act(async () => button("导出").click());
  await act(async () => button("打开所在位置").click());
  expect(document.body.textContent).toContain("正在打开");

  await act(async () => root.render(<DiagnosticsExportDialog open={false} onClose={() => {}} />));
  await act(async () => root.render(<DiagnosticsExportDialog open onClose={() => {}} />));
  await act(async () => button("导出").click());
  await act(async () => button("打开所在位置").click());
  expect(document.body.textContent).toContain("D:/new.zip");

  await act(async () => rejectOld(new Error("old file manager unavailable")));
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.textContent).toContain("正在打开");

  await act(async () => finishNew());
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.textContent).toContain("D:/new.zip");
  expect(button("打开所在位置").disabled).toBe(false);
});
