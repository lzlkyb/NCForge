// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ invoke: vi.fn(), toast: vi.fn(), busy: vi.fn(), auth: vi.fn(), committed: vi.fn(), reverted: vi.fn(), refresh: vi.fn(), projects: vi.fn() }));
vi.mock("../lib/tauri", () => ({ invoke: h.invoke, listen: vi.fn() }));
vi.mock("../lib/treeProjects", () => ({ workspaceProjects: () => h.projects() }));
vi.mock("../components/ui/toast", () => ({ toast: h.toast }));
vi.mock("../lib/dbConfirm", () => ({ askUnsavedFiles: vi.fn() }));
import { useSvnChanges } from "./useSvnChanges";
import { setSession } from "../lib/workspaceSession";
import { acknowledgeSvnUnknown, getSvnDraft, setSvnMessage, syncSvnDraft } from "../lib/svnDraft";
import { getSvnWrite } from "../lib/svnWrite";
import { resetSvnTargetRoots } from "../lib/svnTargets";
import { clearCompletedOperations, getOperations } from "../lib/operations";
import { invalidateWorkspaceRequests } from "../lib/workspaceEpoch";
import type { ChangeItem } from "../lib/svn";
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement, workspace = "", otherRoot = "", path = "", index = 0;
let actions: ReturnType<typeof useSvnChanges>;
let commitResolve: ((value: unknown) => void) | null;
const item = (over: Partial<ChangeItem> & { path: string }): ChangeItem => ({ root: workspace, rel: over.path.split("/").pop() ?? "a.java", module: "a", letter: "M", status: "M", revision: 1, isDir: false, ignored: false, ...over });
const status = () => ({ changes: { groups: [{ root: workspace, module: "a", items: [item({ path })] }], shown: 1, total: 1, ignored: 0 }, scanned: 1, reviewed: [], generatedAtMs: 1, hasConflict: false });
function Harness() {
  // 归属根：落在 workspace 里归 workspace，其余归另一个工程（多根用例用）
  actions = useSvnChanges({ setBusy: h.busy, setAuth: h.auth, refresh: h.refresh, onCommitted: h.committed, onReverted: h.reverted, rootOf: p => p.toLowerCase().startsWith(workspace.toLowerCase()) ? workspace : otherRoot });
  return <span>{actions.writeBusy?.kind ?? "idle"}</span>;
}
beforeEach(async () => {
  workspace = `C:/changes-hook-${++index}`; otherRoot = ""; path = `${workspace}/a.java`; commitResolve = null;
  Object.values(h).forEach(mock => mock.mockReset());
  // 目标根缓存是模块级的：每个用例都从「清单里只有会话根」开始
  resetSvnTargetRoots();
  h.projects.mockResolvedValue([{ root: workspace }]);
  setSession({ root: workspace, tabs: [] });
  syncSvnDraft(workspace, [item({ path })]); setSvnMessage(workspace, "修复保存");
  h.refresh.mockImplementation(async () => status());
  h.invoke.mockImplementation(async (command: string) => {
    if (command === "svn_status") return status();
    if (command === "svn_commit") return { revision: 8, author: "dev", added: [] };
    if (command === "svn_update") return { revision: 9 };
    return null;
  });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<Harness />));
});
afterEach(async () => {
  if (commitResolve) await act(async () => commitResolve?.({ revision: 8, author: "dev", added: [] }));
  await act(async () => root.unmount()); host.remove(); clearCompletedOperations();
});

describe("SVN 提交及状态收尾", () => {
  it("同帧重复提交与更新受共同锁保护，只发一次提交", async () => {
    h.invoke.mockImplementation(async (command: string) => {
      if (command === "svn_status") return status();
      if (command === "svn_commit") return new Promise(resolve => { commitResolve = resolve; });
      return { revision: 9 };
    });
    let first!: Promise<unknown>;
    await act(async () => {
      first = actions.doCommit("修复保存", [path]);
      await actions.doCommit("修复保存", [path]);
      await actions.doUpdate();
    });
    expect(getSvnWrite(workspace)?.kind).toBe("commit");
    expect(h.busy.mock.calls[h.busy.mock.calls.length - 1]?.[0]).toBe("commit");
    expect(h.invoke.mock.calls.filter(([command]) => command === "svn_commit")).toHaveLength(1);
    expect(h.invoke.mock.calls.filter(([command]) => command === "svn_update")).toHaveLength(0);
    await act(async () => { commitResolve?.({ revision: 8, author: "dev", added: [] }); await first; });
    commitResolve = null;
    expect(getSvnWrite(workspace)).toBeNull(); expect(h.committed).toHaveBeenCalledOnce();
  });
  it("服务器确认后刷新失败仍保留提交成功，草稿完成且不重放", async () => {
    h.refresh.mockRejectedValueOnce(new Error("扫描失败"));
    await act(async () => { expect((await actions.doCommit("修复保存", [path]))?.revision).toBe(8); });
    expect(getSvnDraft(workspace).message).toBe(""); expect(getSvnDraft(workspace).picked.size).toBe(0);
    expect(getSvnDraft(workspace).lastCommit?.revision).toBe(8);
    expect(h.toast).toHaveBeenCalledWith(expect.stringContaining("但刷新未完成"), "warning");
    expect(getOperations().find(task => task.key === `svn.commit:${workspace}`)?.state).toBe("success");
  });
  it("服务器响应超时保留草稿并阻止重试，用户核实后才放行", async () => {
    h.invoke.mockImplementation(async command => {
      if (command === "svn_status") return status();
      if (command === "svn_commit") throw new Error("timeout|提交等待超时");
      return null;
    });
    await act(async () => { await actions.doCommit("修复保存", [path]); await actions.doCommit("修复保存", [path]); });
    expect(h.invoke.mock.calls.filter(([command]) => command === "svn_commit")).toHaveLength(1);
    expect(getSvnDraft(workspace).unknown?.paths).toEqual([path]);
    expect(getSvnDraft(workspace).message).toBe("修复保存");
    expect(h.committed).not.toHaveBeenCalled();
    acknowledgeSvnUnknown(workspace);
    await act(async () => { await actions.doCommit("修复保存", [path]); });
    expect(h.invoke.mock.calls.filter(([command]) => command === "svn_commit")).toHaveLength(2);
  });
  it("明确认证拒绝保留草稿并打开账号框，没有未知结果标记", async () => {
    h.invoke.mockImplementation(async command => {
      if (command === "svn_status") return status();
      throw new Error("auth|凭据拒绝");
    });
    await act(async () => { await actions.doCommit("修复保存", [path]); });
    expect(h.auth).toHaveBeenCalledWith({ open: true, error: null });
    expect(getSvnDraft(workspace).unknown).toBeNull(); expect(getSvnDraft(workspace).message).toBe("修复保存");
  });
  it("提交完成前切会话工程，提交照常完成并刷新（判据是归属根，不是会话根）", async () => {
    h.invoke.mockImplementation(async command => {
      if (command === "svn_status") return status();
      if (command === "svn_commit") return new Promise(resolve => { commitResolve = resolve; });
      return null;
    });
    let first!: Promise<unknown>;
    await act(async () => { first = actions.doCommit("修复保存", [path]); });
    setSession({ root: "D:/new-workspace" }); invalidateWorkspaceRequests();
    await act(async () => { commitResolve?.({ revision: 8, author: "dev", added: [] }); await first; });
    commitResolve = null;
    expect(getSvnDraft(workspace).lastCommit?.revision).toBe(8);
    expect(h.committed).toHaveBeenCalledOnce();
    expect(h.refresh).toHaveBeenCalledWith(true);
  });
  it("一批提交跨两个工程：按归属根分组，各锁各的、各提交各的", async () => {
    otherRoot = "D:/other-ws";
    const otherPath = `${otherRoot}/b.java`;
    h.projects.mockResolvedValue([{ root: workspace }, { root: otherRoot }]);
    syncSvnDraft(otherRoot, [item({ root: otherRoot, path: otherPath, rel: "b.java", module: "b" })]);
    h.invoke.mockImplementation(async (command: string) => {
      if (command === "svn_status") return { changes: { groups: [{ root: workspace, module: "a", items: [item({ path })] }, { root: otherRoot, module: "b", items: [item({ root: otherRoot, path: otherPath, rel: "b.java", module: "b" })] }], shown: 2, total: 2, ignored: 0 }, scanned: 2, reviewed: [], generatedAtMs: 1, hasConflict: false };
      if (command === "svn_commit") return { revision: 8, author: "dev", added: [] };
      return null;
    });
    await act(async () => { await actions.doCommit("修复保存", [path, otherPath]); });
    const sent = h.invoke.mock.calls.filter(([command]) => command === "svn_commit");
    expect(sent).toHaveLength(2);
    expect(sent[0][1].expectedRoot).toBe(workspace);
    expect(sent[0][1].paths).toEqual([path]);
    expect(sent[1][1].expectedRoot).toBe(otherRoot);
    expect(sent[1][1].paths).toEqual([otherPath]);
    // 两边的草稿都完成（各自根的 picked 清空），面板选择只收一次尾
    expect(getSvnDraft(workspace).picked.size).toBe(0);
    expect(getSvnDraft(otherRoot).picked.size).toBe(0);
    expect(h.committed).toHaveBeenCalledOnce();
    expect(h.refresh).toHaveBeenCalledWith(true);
    expect(getSvnWrite(workspace)).toBeNull(); expect(getSvnWrite(otherRoot)).toBeNull();
  });
  it("提交后目标根被移出导入清单：静默收手，不刷新也不报错", async () => {
    h.invoke.mockImplementation(async command => {
      if (command === "svn_status") return status();
      if (command === "svn_commit") { resetSvnTargetRoots(); h.projects.mockResolvedValue([{ root: "D:/only-other" }]); return { revision: 8, author: "dev", added: [] }; }
      return null;
    });
    await act(async () => { await actions.doCommit("修复保存", [path]); });
    // 提交本身成功：草稿记账、UI 收尾照常；只是不再发起刷新（用户主动移的，不是异常）
    expect(getSvnDraft(workspace).lastCommit?.revision).toBe(8);
    expect(h.committed).toHaveBeenCalledOnce();
    expect(h.refresh).not.toHaveBeenCalled();
    expect(h.toast.mock.calls.some(([message, tone]) => tone === "error" || String(message).includes("但刷新未完成"))).toBe(false);
  });
  it("提交后导入清单取不到：只提示刷新未完成，不当提交失败", async () => {
    h.invoke.mockImplementation(async command => {
      if (command === "svn_status") return status();
      if (command === "svn_commit") { resetSvnTargetRoots(); h.projects.mockRejectedValue(new Error("桥没起来")); return { revision: 8, author: "dev", added: [] }; }
      return null;
    });
    await act(async () => { await actions.doCommit("修复保存", [path]); });
    expect(getSvnDraft(workspace).lastCommit?.revision).toBe(8);
    expect(h.refresh).not.toHaveBeenCalled();
    expect(h.toast).toHaveBeenCalledWith(expect.stringContaining("但刷新未完成"), "warning");
  });
  it("目标根不在清单里：预检就停，不发提交", async () => {
    h.projects.mockResolvedValue([{ root: "D:/only-other" }]);
    await act(async () => { await actions.doCommit("修复保存", [path]); });
    expect(h.invoke.mock.calls.filter(([command]) => command === "svn_commit")).toHaveLength(0);
    expect(h.toast).toHaveBeenCalledWith(expect.stringContaining("工程已不在导入清单内"), "error");
  });
  it("更新后刷新未返回时不宣称无冲突", async () => {
    h.refresh.mockResolvedValueOnce(undefined);
    await act(async () => { await actions.doUpdate(); });
    expect(h.toast).toHaveBeenCalledWith(expect.stringContaining("已更新到 r9，但刷新未完成"), "warning");
    expect(h.toast.mock.calls.some(([message, tone]) => tone === "success" && String(message).includes("状态已核对"))).toBe(false);
  });
  it("全工作副本更新阻止已打开但未保存的编辑", async () => {
    setSession({ tabs:[{path,name:"A.java",dirty:true}] as never });
    await act(async () => { await actions.doUpdate(9); });
    expect(h.invoke.mock.calls.some(([command]) => command === "svn_update")).toBe(false);
    expect(h.toast).toHaveBeenCalledWith(expect.stringContaining("未保存文件"),"error");
  });
});
