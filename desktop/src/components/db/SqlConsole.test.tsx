// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SqlTab } from "../../lib/dbStore";
import type { RunStmt, SqlEditorApi, SqlExecutionScope, SqlRunMode } from "./SqlEditor";
import type { SqlConsoleFocus } from "../../hooks/useSqlConsoleSplit";
const mocks = vi.hoisted(() => ({
  run: vi.fn(), explain: vi.fn(), cancel: vi.fn(), cancelOperation: vi.fn(), reveal: vi.fn(), focus: vi.fn(), toast: vi.fn(),
  mounts: 0, unmounts: 0, schema: "APP",
  targets: {} as Record<string, Record<"current" | "script", RunStmt[]>>,
  publish: null as ((scope: SqlExecutionScope) => void) | null,
}));
vi.mock("../../lib/dbActions", () => ({ runStatements: mocks.run, explain: mocks.explain }));
vi.mock("../../lib/dbApi", () => ({ dbApi: { cancel: mocks.cancel }, dbSourceOf: () => "测试库" }));
vi.mock("../../lib/db", () => ({ friendlyDbError: (error: unknown) => String(error) }));
vi.mock("../../lib/operations", () => ({ cancelOperation: mocks.cancelOperation, getOperations: () => [] }));
vi.mock("../../lib/resultExport", () => ({ guessTable: () => "DUAL" }));
vi.mock("../../lib/dbStore", () => ({ isRunning: (t: { run?: unknown } | null | undefined) => !!t?.run, useDbSelector: (selector: (state: { sessionPanel: null; tabs: SqlTab[] }) => unknown) => selector({ sessionPanel: null, tabs: [] }), closeSessionPanel: () => {}, openSessionPanel: () => {}, sqlTabOf: () => ({ connId: "c1" }), connOf: () => ({ url: "jdbc:oracle:thin:@test", user: "APP" }), rtOf: () => ({ currentSchema: mocks.schema }) }));
vi.mock("../ui/toast", () => ({ toast: mocks.toast }));
vi.mock("./HistoryDrawer", () => ({ HistoryDrawer: () => null }));
vi.mock("./SnippetDrawer", () => ({ SnippetDrawer: () => null }));
vi.mock("./SessionDrawer", () => ({ SessionDrawer: () => null }));
vi.mock("./InsertExportDialog", () => ({ InsertExportDialog: () => null }));
vi.mock("./ValueSearchDialog", () => ({ ValueSearchDialog: () => null }));
vi.mock("./ScriptReplayDialog", () => ({ ScriptReplayDialog: () => null }));
// 弹框本身单独测（SqlDangerDialog.test.tsx）；这里只验「拦住了没有」。
vi.mock("./SqlDangerDialog", () => ({ SqlDangerDialog: ({ items, onCancel, onConfirm }: { items: { finding: { table: string } }[]; onCancel: () => void; onConfirm: () => void }) =>
  <div data-danger={items.length} data-table={items[0].finding.table}>
    <button onClick={onCancel}>取消，不执行</button><button onClick={onConfirm}>仍要执行</button>
  </div> }));
vi.mock("./SqlToolbar", () => ({ SqlToolbar: ({ scope, onRun, onStop, focusMode, onFocusChange }: {
  scope: SqlExecutionScope | null; onRun: (mode: SqlRunMode, collectStats?: boolean) => void; onStop: () => void; focusMode: SqlConsoleFocus; onFocusChange: (mode: SqlConsoleFocus) => void;
}) => <div data-scope={JSON.stringify(scope)} data-focus-mode={focusMode}>
  <button onClick={() => onRun("auto")}>执行</button><button onClick={() => onRun("current")}>执行当前</button><button onClick={() => onRun("script")}>执行脚本</button><button onClick={onStop}>停止</button>
  <button onClick={() => onRun("current", true)}>执行并采集统计</button>
  <button onClick={() => onFocusChange("results")}>专注结果</button><button onClick={() => onFocusChange("editor")}>专注编辑器</button><button onClick={() => onFocusChange("split")}>还原布局</button>
</div> }));
vi.mock("./SqlEditor", async () => {
  const { useLayoutEffect } = await import("react");
  return { SqlEditor: ({ tabId, initial, visible, apiRef, onScope }: { tabId: string; initial: string; visible: boolean; apiRef: { current: SqlEditorApi | null }; onScope: (scope: SqlExecutionScope) => void }) => {
    useLayoutEffect(() => { mocks.mounts++; return () => { mocks.unmounts++; }; }, []);
    useLayoutEffect(() => {
      const api: SqlEditorApi = { target: mode => mocks.targets[tabId][mode === "auto" ? "script" : mode], reveal: line => mocks.reveal(tabId, line), focus: () => mocks.focus(tabId), format: () => {}, insert: () => {}, setText: () => {} };
      apiRef.current = api; mocks.publish = onScope;
      onScope({ tabId, selected: false, statements: api.target("current") });
      return () => { apiRef.current = null; };
    }, [tabId, apiRef, onScope]);
    return <div className="dbx-editor" hidden={!visible}><textarea defaultValue={initial} /></div>;
  } };
});
vi.mock("./ResultPanel", () => ({ ResultPanel: ({ height }: { height: number }) => <div className="dbx-res" role="grid" tabIndex={0} data-height={height} /> }));
import { SqlConsole } from "./SqlConsole";
import { ViewActivityContext } from "../../lib/viewActivity";
const base: SqlTab = { id: "a", kind: "sql", title: "SQL 1", connId: "c1", sql: "select 1 from dual;", maxRows: 200, timeoutSec: 30, results: [], output: [], plan: null, view: null, slot: "1" };
let root: Root, host: HTMLDivElement, frames: FrameRequestCallback[];
beforeEach(() => {
  vi.clearAllMocks(); mocks.mounts = 0; mocks.unmounts = 0; mocks.publish = null;
  mocks.schema = "APP";
  const first = { text: "select 1 from dual", startLine: 2, endLine: 4 };
  mocks.targets = { a: { current: [first], script: [first, { text: "select 2 from dual", startLine: 6, endLine: 6 }] }, b: { current: [{ text: "select 3 from dual", startLine: 1, endLine: 1 }], script: [] } };
  mocks.run.mockReset().mockResolvedValue({}); mocks.cancel.mockResolvedValue({});
  frames = []; localStorage.clear(); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const render = (tab: SqlTab = base, active = true) => act(() => root.render(<ViewActivityContext.Provider value={active}><SqlConsole tab={tab} /></ViewActivityContext.Provider>));
const click = (label: string) => act(() => [...host.querySelectorAll("button")].find(button => button.textContent === label)!.click());
const shown = () => JSON.parse(host.querySelector("[data-scope]")!.getAttribute("data-scope")!) as SqlExecutionScope | null;
it("主执行通过 auto 获取整篇实际目标", async () => {
  render(); await act(async () => click("执行"));
  expect(mocks.run).toHaveBeenCalledExactlyOnceWith("a", mocks.targets.a.script, { collectStats: false, dangerConfirmed: true });
});

it("参数只填写一次并显示执行目标，schema 变化后取消旧请求", async () => {
  mocks.targets.a.current = [{ text: "select :code from dual where :CODE is not null", startLine: 1 }];
  render();
  click("执行当前");
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("测试库 · APP");
  expect(dialog.querySelectorAll("input")).toHaveLength(1);
  expect(mocks.run).not.toHaveBeenCalled();
  mocks.schema = "OTHER";
  await act(async () => dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  expect(mocks.run).not.toHaveBeenCalled();
  expect(mocks.toast).toHaveBeenCalledWith("执行目标已变化，请重新发起查询。", "warning");
  click("执行当前");
  const next = document.querySelector('[role="dialog"]')!;
  await act(async () => next.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  expect(mocks.run).toHaveBeenCalledWith("a", mocks.targets.a.current, expect.objectContaining({
    bindings: [{ sql: "select :1 from dual where :2 is not null", params: ["", ""] }],
  }));
});

it("工具条范围与实际交给执行器的目标一致", async () => {
  render(); expect(shown()?.statements).toEqual(mocks.targets.a.current);
  await act(async () => click("执行当前"));
  expect(mocks.run).toHaveBeenCalledExactlyOnceWith("a", mocks.targets.a.current, { collectStats: false, dangerConfirmed: true });
});

it("诊断执行将采集选项传入执行器", async () => {
  render();
  await act(async () => click("执行并采集统计"));
  expect(mocks.run).toHaveBeenCalledExactlyOnceWith("a", mocks.targets.a.current, { collectStats: true, dangerConfirmed: true });
});

it("脚本执行中冻结实际执行范围，随后修改编辑器不会把范围改成下一条 SQL", async () => {
  let finish!: (value: object) => void;
  mocks.run.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  render(); click("执行脚本"); render({ ...base, run: { id: 1, connId: "c1", at: 0, slot: null, kind: "execute" } });
  expect(shown()?.statements).toEqual(mocks.targets.a.script);
  act(() => mocks.publish!({ tabId: "a", selected: true, statements: [{ text: "select 99", startLine: 20, endLine: 20 }] }));
  expect(shown()?.statements).toEqual(mocks.targets.a.script);
  await act(async () => finish({}));
  render(); expect(shown()?.statements[0].text).toBe("select 99");
});

it("专注布局保持编辑器实例、草稿与选区，标签间独立保存模式", () => {
  render(); const editor = host.querySelector("textarea")!;
  editor.value = "select draft"; editor.setSelectionRange(2, 8); editor.scrollTop = 48;
  click("专注结果"); act(() => { frames.splice(0).forEach(callback => callback(0)); });
  expect(host.querySelector<HTMLDivElement>(".dbx-editor")?.hidden).toBe(true);
  expect(host.querySelector(".dbx-res")?.getAttribute("data-height")).toBe("600");
  render({ ...base, id: "b" }); expect(host.querySelector(".dbx-console-main")?.getAttribute("data-focus")).toBe("split");
  render(); expect(host.querySelector(".dbx-console-main")?.getAttribute("data-focus")).toBe("results");
  click("专注编辑器"); click("还原布局");
  expect(host.querySelector("textarea")).toBe(editor); expect(editor.value).toBe("select draft");
  expect(editor.selectionStart).toBe(2); expect(editor.selectionEnd).toBe(8); expect(editor.scrollTop).toBe(48);
  expect(mocks.mounts).toBe(1); expect(mocks.unmounts).toBe(0); expect(mocks.run).not.toHaveBeenCalled();
});

it("旧标签的异步执行失败不会定位到新标签或抢走光标", async () => {
  let finish!: (value: { failLine: number }) => void;
  mocks.run.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  render(); click("执行当前"); render({ ...base, id: "b" });
  expect(shown()?.tabId).toBe("b");
  await act(async () => finish({ failLine: 8 }));
  expect(mocks.reveal).not.toHaveBeenCalled();
});

it("进入比对后后台查询失败仍保留原编辑器光标与实例", async () => {
  let finish!: (value: { failLine: number }) => void;
  mocks.run.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  render(); const editor = host.querySelector("textarea")!;
  editor.setSelectionRange(3, 9); click("执行当前"); render(base, false);
  expect(host.querySelector<HTMLDivElement>(".dbx-editor")?.hidden).toBe(true);
  await act(async () => finish({ failLine: 8 }));
  expect(mocks.reveal).not.toHaveBeenCalled();
  render(); expect(host.querySelector("textarea")).toBe(editor);
  expect(editor.selectionStart).toBe(3); expect(editor.selectionEnd).toBe(9);
  expect(mocks.mounts).toBe(1); expect(mocks.unmounts).toBe(0);
});

it("停止仍使用当前标签的独立会话槽", async () => {
  render({ ...base, run: { id: 1, connId: "c1", at: 0, slot: null, kind: "execute" } });
  await act(async () => click("停止"));
  expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith("c1", "1");
});

it("没有 WHERE 的 DELETE 先弹确认，取消就一条都不执行", async () => {
  const stmt = { text: "delete from bd_material", startLine: 1, endLine: 1 };
  mocks.targets.a.current = [stmt];
  render(); await act(async () => click("执行当前"));
  expect(mocks.run).not.toHaveBeenCalled();
  const box = host.querySelector("[data-danger]")!;
  expect(box.getAttribute("data-danger")).toBe("1");
  expect(box.getAttribute("data-table")).toBe("bd_material");
  await act(async () => click("取消，不执行"));
  expect(mocks.run).not.toHaveBeenCalled();
  expect(host.querySelector("[data-danger]")).toBeNull();
});

it("确认后执行的是弹框里那一段语句，不是编辑器当前内容", async () => {
  const stmt = { text: "delete from bd_material", startLine: 1, endLine: 1 };
  mocks.targets.a.current = [stmt];
  render(); await act(async () => click("执行当前"));
  // 弹框还开着的时候编辑器被改了：执行范围必须仍是确认过的那一条
  mocks.targets.a.current = [{ text: "delete from somewhere_else", startLine: 1, endLine: 1 }];
  await act(async () => click("仍要执行"));
  expect(mocks.run).toHaveBeenCalledExactlyOnceWith("a", [stmt], { collectStats: false, dangerConfirmed: true });
});

it("有 WHERE 的写语句和纯查询不拦", async () => {
  mocks.targets.a.current = [{ text: "update t set a = 1 where id = 2", startLine: 1, endLine: 1 }];
  render(); await act(async () => click("执行当前"));
  expect(mocks.run).toHaveBeenCalledOnce();
  expect(host.querySelector("[data-danger]")).toBeNull();
});

it("弹框开着的时候切标签：弹框消失，绝不会把 A 的语句跑在 B 的连接上", async () => {
  mocks.targets.a.current = [{ text: "delete from bd_material", startLine: 1, endLine: 1 }];
  render(); await act(async () => click("执行当前"));
  expect(host.querySelector("[data-danger]")).not.toBeNull();
  // 同一个 SqlConsole 实例换成另一个标签（DbTab 里没有 key，组件会被复用）
  const other: SqlTab = { ...base, id: "b", connId: "c2", slot: "2" };
  render(other);
  expect(host.querySelector("[data-danger]")).toBeNull();
  expect(mocks.run).not.toHaveBeenCalled();
});
