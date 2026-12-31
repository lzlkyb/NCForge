// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { WorkbenchShell } from "./WorkbenchShell";
import { setSession } from "../../lib/workspaceSession";
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({}) }));
vi.mock("../../lib/workspace", async importOriginal => ({
  ...await importOriginal<typeof import("../../lib/workspace")>(), getWorkspace: async () => null,
}));
const renders = vi.hoisted(() => vi.fn());
vi.mock("../tabs/FilesTab", () => ({ FilesTab: () => { renders(); return <textarea defaultValue="draft" />; } }));
vi.mock("./WorkbenchFrame", () => ({ WorkbenchFrame: ({ tool }: { tool: ReactNode }) => <>{tool}</> }));
vi.mock("./WorkspaceSkeleton", () => ({ WorkspaceSkeleton: () => null }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("switching tools does not rebuild the retained file session", async () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host); renders.mockClear();
  setSession({ root: "D:/project" });
  try {
    await act(async () => root.render(<WorkbenchShell activeTab="files" tool={null} />));
    await act(() => vi.dynamicImportSettled());
    await act(() => vi.dynamicImportSettled());
    const textarea = host.querySelector("textarea")!; textarea.value = "unsaved";
    expect(renders).toHaveBeenCalledOnce();
    for (const page of ["db", "svn", "meta", "settings", "files"]) {
      await act(async () => root.render(<WorkbenchShell activeTab={page} tool={null} />));
    }
    expect(renders).toHaveBeenCalledOnce();
    expect(host.querySelector("textarea")).toBe(textarea); expect(textarea.value).toBe("unsaved");
  } finally { act(() => root.unmount()); host.remove(); }
});

it("没有工程时仅载入欢迎页，服务请求仍能唤起完整工作台", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  renders.mockClear();
  setSession({ root: undefined, panelOpen: false });
  try {
    await act(async () => root.render(<WorkbenchShell activeTab="files" tool={null} />));
    await act(() => vi.dynamicImportSettled());
    await act(() => vi.dynamicImportSettled());
    expect(host.textContent).toContain("选择工程目录");
    expect(renders).not.toHaveBeenCalled();
    await act(async () => setSession({ panelOpen: true, panelTab: "svc" }));
    await act(() => vi.dynamicImportSettled());
    expect(host.querySelector("textarea")).toBeTruthy();
    await act(async () => setSession({ panelOpen: false }));
    expect(host.querySelector("textarea")).toBeTruthy();
  } finally { act(() => root.unmount()); }
});
