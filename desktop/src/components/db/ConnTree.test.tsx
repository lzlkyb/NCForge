// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("../../lib/dbActions", () => ({ deleteConn: vi.fn(), disconnectConn: vi.fn(), duplicateConn: vi.fn(), moveConn: vi.fn(), newConsole: vi.fn(), openTable: vi.fn(), refreshMeta: vi.fn() }));
vi.mock("../../lib/dbConfirm", () => ({ ensureConnected: vi.fn() }));
vi.mock("../../lib/dbStore", () => {
  const S = { conns: [{ id: "c1", name: "开发库", env: "dev", url: "", user: "u" }], tabs: [], active: null, loaded: true, loadError: null, rt: {} };
  return { useDbSelector: (sel: (s: typeof S) => unknown) => sel(S), useDbConns: () => S.conns, useDbRt: () => S.rt,
    rtOf: () => ({ status: "connected", tables: [{ name: "ORG_DEPT_ARCHIVE" }, { name: "ORG_DEPT" }], ncNames: { org_dept_archive: "历史部门", org_dept: "部门" } }),
    defaultConnId: () => "c1", loadConns: vi.fn(), openConnDialog: vi.fn(), openDictTab: vi.fn(), showObjectFinder: vi.fn() };
});
vi.mock("./ConnObjects", () => ({ ConnObjects: () => <span>连接对象</span> }));
vi.mock("./FavoriteSection", () => ({ FavoriteSection: () => null }));
vi.mock("./PasswordResetDialog", () => ({ PasswordResetDialog: () => null }));
import { ConnTree } from "./ConnTree";
import { showObjectFinder } from "../../lib/dbStore";
import { openTable } from "../../lib/dbActions";
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); act(() => root.render(<ConnTree />)); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
it("连接栏内的查找图标仍打开对象查找器", () => {
  const find = host.querySelector<HTMLButtonElement>('.dbx-side-head [aria-label="查找数据库对象"]')!;
  expect(find.title).toContain("Ctrl+Alt+O");
  act(() => find.click());
  expect(showObjectFinder).toHaveBeenCalledOnce();
});
it("单击仅选择连接，双击展开，箭头收起且关联真实对象区域", () => {
  const row = host.querySelector<HTMLButtonElement>(".dbx-crow")!;
  expect(row.getAttribute("aria-expanded")).toBe("false");
  act(() => row.click());
  expect(row.getAttribute("aria-expanded")).toBe("false");
  expect(row.hasAttribute("data-active")).toBe(true);
  act(() => row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
  expect(row.getAttribute("aria-expanded")).toBe("true");
  expect(document.getElementById(row.getAttribute("aria-controls")!)?.textContent).toContain("连接对象");
  act(() => row.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })));
  expect(row.getAttribute("aria-expanded")).toBe("false");
  expect(row.hasAttribute("aria-controls")).toBe(false);
});
it("搜索框回车优先打开中文名精确匹配的表，输入法确认时不触发", () => {
  const input = host.querySelector<HTMLInputElement>(".dbx-side-filter")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "部门");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: true }));
  });
  expect(openTable).not.toHaveBeenCalled();
  act(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  expect(openTable).toHaveBeenCalledExactlyOnceWith("c1", "ORG_DEPT");
});
