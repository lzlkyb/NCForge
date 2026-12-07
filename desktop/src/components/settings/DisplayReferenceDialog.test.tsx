// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const collect = vi.hoisted(() => vi.fn());
vi.mock("../../lib/displayDiagnostics", () => ({ collectDisplayDiagnostics: collect }));
vi.mock("../ui/Modal", () => ({ Modal: ({ open, children }: { open: boolean; children: ReactNode }) => open ? <div role="dialog">{children}</div> : null }));
import { DisplayReferenceDialog } from "./DisplayReferenceDialog";
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement;
const close = vi.fn(), exportNow = vi.fn();
const good = { captureStatus: "ok", devicePixelRatio: 1.25, viewport: { width: 1000, height: 700, scale: 1 },
  fonts: { probe: { status: "complete", probes: [{ family: "Noto Sans SC", status: "loaded" }, { family: "JetBrains Mono", status: "error" }] } } };
const render = (open = true) => act(async () => root.render(<DisplayReferenceDialog open={open} onClose={close} onExport={exportNow} />));
const button = (label: string) => [...host.querySelectorAll("button")].find(node => node.textContent?.trim() === label)!;
beforeEach(() => {
  collect.mockReset().mockResolvedValue(good); close.mockClear(); exportNow.mockClear();
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

it("closed panel does not probe; opening shows fixed samples and explicit failures without changing preferences", async () => {
  const before = localStorage.length, density = document.documentElement.dataset.uiDensity;
  await render(false); expect(collect).not.toHaveBeenCalled();
  await render();
  expect(host.querySelectorAll(".display-reference-text")).toHaveLength(9);
  expect(host.querySelectorAll(".display-reference-text")[2].getAttribute("style")).toContain("font-weight: 600");
  expect(host.textContent).toContain("JetBrains Mono：加载失败");
  expect(host.textContent).toContain("设备像素比 1.25");
  expect(localStorage.length).toBe(before); expect(document.documentElement.dataset.uiDensity).toBe(density);
  await act(async () => button("导出诊断包").click()); expect(exportNow).toHaveBeenCalledOnce();
  await act(async () => button("关闭").click()); expect(close).toHaveBeenCalledOnce();
});

it("closing and reopening ignores stale probes, supports retry and timeout feedback", async () => {
  let finish!: (value: unknown) => void;
  collect.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await render(); expect(button("重新采样").disabled).toBe(true);
  await render(false); await render();
  await act(async () => finish({ captureStatus: "unavailable" }));
  expect(host.textContent).toContain("设备像素比 1.25");
  collect.mockResolvedValueOnce({ ...good, fonts: { probe: { status: "timeout", probes: [] } } });
  await act(async () => button("重新采样").click());
  expect(host.textContent).toContain("字体检查超时");
});

it("unsupported and unavailable hosts keep an export route and honest status", async () => {
  collect.mockResolvedValueOnce({ ...good, fonts: { probe: { status: "unsupported", probes: [] } } });
  await render(); expect(host.textContent).toContain("不支持字体加载检查");
  collect.mockResolvedValueOnce({ captureStatus: "unavailable" });
  await act(async () => button("重新采样").click());
  expect(host.textContent).toContain("当前环境无法完成采样");
  expect(button("导出诊断包").disabled).toBe(false);
});
