// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { JavaEditingDialogs } from "./JavaEditingDialogs";
import { getJavaEditingDialog, showJavaEditingDialog, type JavaImportRequest } from "../../lib/javaEditingDialogStore";
const mocks = vi.hoisted(() => ({ apply: vi.fn(), toast: vi.fn() }));
vi.mock("../ui/Modal", () => ({ Modal: ({ children, onClose }: { children: ReactNode; onClose: () => void }) => <section><button aria-label="模拟 Escape" onClick={onClose}>Escape</button>{children}</section> }));
vi.mock("./JavaTemplateManager", () => ({ JavaTemplateManager: () => <div>模板管理</div> }));
vi.mock("../../lib/javaPasteImports", () => ({ applyPasteImports: mocks.apply }));
vi.mock("../ui/toast", () => ({ toast: mocks.toast }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it("载入依赖时可以取消等待，晚返回不关闭后来打开的窗口或播报虚假的完成", async () => {
  let resolve!: (value: number) => void;
  mocks.apply.mockReturnValue(new Promise<number>(done => { resolve = done; }));
  const request = { path: "D:/ws/A.java", version: 1, epoch: 1,
    choices: [{ simple: "Foo", names: [{ name: "nc.a.Foo", source: "a.jar", library: true }] }], notes: [] } as unknown as JavaImportRequest;
  const host = document.createElement("div"), root = createRoot(host);
  try {
    await act(async () => { showJavaEditingDialog({ kind: "imports", request }); root.render(<JavaEditingDialogs />); });
    await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === "补充所选导入")!.click());
    expect(host.textContent).toContain("取消等待");
    const signal = mocks.apply.mock.calls[0][2] as AbortSignal;
    await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === "取消等待")!.click());
    expect(signal.aborted).toBe(true); expect(getJavaEditingDialog()).toBeNull();
    await act(async () => showJavaEditingDialog({ kind: "templates" }));
    await act(async () => { resolve(1); await Promise.resolve(); });
    expect(getJavaEditingDialog()?.kind).toBe("templates"); expect(mocks.toast).not.toHaveBeenCalled();
  } finally { await act(async () => { root.unmount(); showJavaEditingDialog(null); }); }
});
