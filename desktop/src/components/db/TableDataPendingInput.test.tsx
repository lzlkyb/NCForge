// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ invoke: vi.fn(), ask: vi.fn(), patch: vi.fn() }));
vi.mock("../../lib/tauri", () => ({ invoke: mocks.invoke }));
vi.mock("../../lib/dbConfirm", () => ({ ask: mocks.ask }));
vi.mock("../../lib/dbStore", async orig => ({ ...await orig<typeof import("../../lib/dbStore")>(), patchTab: mocks.patch }));
vi.mock("./SourceView", () => ({ SourceView: () => null }));
vi.mock("./TableMoreActions", () => ({ TableMoreActions: () => null }));
vi.mock("./SqlCodeViewer", () => ({ SqlCodeViewer: () => null }));
vi.mock("./StructDiffDialog", () => ({ StructDiffDialog: () => null }));
vi.mock("./ImportDialog", () => ({ ImportDialog: () => null }));
vi.mock("./TransferRowsDialog", () => ({ TransferRowsDialog: () => null }));
vi.mock("./InsertExportDialog", () => ({ InsertExportDialog: () => null }));
import { TablePage } from "./TablePage";
import { __resetDbForTest, connect, setConns } from "../../lib/dbStore";
import { __resetEditsForTest, pendingEdits, pendingForTab, tableEditKey } from "../../lib/dbDirtyEdits";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
HTMLElement.prototype.scrollIntoView = () => {};
const columns = [
  { name: "ID", type: "NUMBER", size: 0, zh: null, full: "NUMBER", pk: true, nullable: false, default: null, comment: null },
  { name: "CODE", type: "VARCHAR2", size: 40, zh: null, full: "VARCHAR2", pk: false, nullable: true, default: null, comment: null },
];
const tx = { autoCommit: false, statements: 0, rows: 0, since: 0 };
let root: Root, host: HTMLDivElement;
beforeEach(async () => {
  localStorage.clear(); sessionStorage.clear(); __resetDbForTest(); __resetEditsForTest();
  mocks.patch.mockReset(); mocks.ask.mockReset().mockResolvedValue(false);
  mocks.invoke.mockReset().mockImplementation(async (cmd, args) => {
    if (cmd === "db_connect") return { url: "jdbc:oracle:thin:@host:1521/test", user: "u", autoCommit: false };
    if (cmd === "db_read_only") return { readOnly: false, tx };
    if (cmd === "db_meta") return args.kind === "columns" ? { columns } : args.kind === "tables" ? { tables: [] } : { names: {} };
    if (cmd === "db_exec_bound") return { kind: "rows", columns, rows: [[1, "original"]], hasMore: false, tx, ms: 1 };
    return null;
  });
  setConns([{ id: "c", name: "Test", env: "test", source: "manual", url: "jdbc:oracle:thin:@host:1521/test", user: "u", propDs: null, autoCommit: false, note: "", hasPassword: false, engine: "rust" }]);
  await connect("c");
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<TablePage tab={{ kind: "table", id: "t", connId: "c", table: "TEST", sub: "data" }} />));
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
function key(el: Element, key: string, init: KeyboardEventInit = {}) {
  act(() => { el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })); });
}
function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const button = (text: string) => [...host.querySelectorAll("button")].find(b => b.textContent === text || b.textContent?.includes(text))!;
it.each(["inline", "full", "expanded"])("未应用输入也保护切子页、关闭和重新查询，模式=%s", async mode => {
  const full = mode !== "inline";
  const cell = host.querySelector<HTMLElement>('[role="gridcell"][id$="-0-1"]')!;
  act(() => { cell.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true })); });
  if (mode === "expanded") {
    key(host.querySelector('[role="grid"]')!, "F2");
    type(host.querySelector<HTMLInputElement>(".dbx-gedit")!, "intermediate");
    key(host.querySelector(".dbx-gedit")!, "Enter", { shiftKey: true });
  } else key(host.querySelector('[role="grid"]')!, full ? "Enter" : "F2", { shiftKey: full });
  const input = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(full ? "textarea.dbx-textedit-area" : ".dbx-gedit")!;
  expect(input).not.toBeNull(); type(input, "unsaved");
  if (mode === "expanded") {
    type(input, "intermediate"); expect(pendingForTab("t")).toBeGreaterThan(0);
    type(input, "unsaved");
  }
  expect(pendingEdits(tableEditKey("t"))).toBeGreaterThan(0);
  expect(pendingForTab("t")).toBeGreaterThan(0);
  await act(async () => button("结构").click());
  expect(mocks.ask).toHaveBeenCalled(); expect(mocks.patch).not.toHaveBeenCalled();
  expect(input.value).toBe("unsaved"); expect(input.isConnected).toBe(true);
  const calls = mocks.invoke.mock.calls.filter(([cmd]) => cmd === "db_exec_bound").length;
  mocks.ask.mockClear(); await act(async () => button("查询").click());
  expect(mocks.ask).toHaveBeenCalled();
  expect(mocks.invoke.mock.calls.filter(([cmd]) => cmd === "db_exec_bound")).toHaveLength(calls);
  expect(input.value).toBe("unsaved");
  type(input, "original"); expect(pendingForTab("t")).toBe(0);
  type(input, "unsaved"); key(input, "Escape");
  if (mode === "expanded") {
    expect(pendingForTab("t")).toBeGreaterThan(0);
    expect(host.querySelector<HTMLInputElement>(".dbx-gedit")!.value).toBe("intermediate");
    key(host.querySelector(".dbx-gedit")!, "Escape");
  }
  expect(pendingForTab("t")).toBe(0);
  act(() => root.unmount()); root = createRoot(host); expect(pendingForTab("t")).toBe(0);
});
