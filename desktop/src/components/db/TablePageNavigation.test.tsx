// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ patch: vi.fn(), connect: vi.fn(), status: "idle" }));
vi.mock("../../lib/dbStore", () => ({
 useConnRt: () => ({ status: mocks.status }), columnsOf: vi.fn(), patchTab: mocks.patch,
 useDbSelector: (select: (s: { conns: {id: string; name: string}[] }) => unknown) => select({ conns: [{ id: "c", name: "测试库" }] }),
}));
vi.mock("../../lib/dbConfirm", () => ({ ensureConnected: mocks.connect, ask: vi.fn() }));
vi.mock("../../lib/dbRelations", () => ({ returnRelated: vi.fn() }));
vi.mock("./DbContextBar", () => ({ DbContextBar: () => null }));
vi.mock("./ImportDialog", () => ({ ImportDialog: () => null }));
vi.mock("./StructDiffDialog", () => ({ StructDiffDialog: () => null }));
vi.mock("./SourceView", () => ({ SourceView: () => null }));
vi.mock("./TableData", () => ({ TableData: () => null }));
vi.mock("./TableMoreActions", () => ({ TableMoreActions: () => null }));
vi.mock("./InsertExportDialog", () => ({ InsertExportDialog: () => null }));
import { TablePage } from "./TablePage";
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it("object tabs share one tab stop and arrow, Home, End navigation", async () => {
 const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
 const tab = { id: "t", connId: "c", table: "TEST", sub: "data", kind: "table" } as const;
 await act(async () => root.render(<TablePage tab={tab} />));
 const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
 expect(tabs.filter(t => t.tabIndex === 0)).toHaveLength(1);
 for (const [key, target] of [["ArrowRight", "struct"], ["End", "ddl"], ["Home", "data"]]) {
  await act(async () => tabs[0].dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
  expect(mocks.patch).toHaveBeenLastCalledWith("t", { sub: target });
  expect(document.activeElement?.id).toBe(`dbx-object-t-${target}`);
 }
 expect(host.querySelector('[role="tabpanel"]')?.getAttribute("aria-labelledby")).toBe(tabs[0].id);
 await act(async () => root.unmount()); host.remove();
});

it("在对象页连接当前库，连接中禁止重复提交", async () => {
 const host = document.createElement("div"), root = createRoot(host);
 const tab = { id: "t", connId: "c", table: "TEST", sub: "data", kind: "table" } as const;
 try {
  await act(async () => root.render(<TablePage tab={tab} />));
  const button = host.querySelector<HTMLButtonElement>(".dbx-empty button")!;
  expect(host.querySelector(".dbx-empty")?.textContent).toContain("测试库");
  await act(async () => button.click());
  expect(mocks.connect).toHaveBeenCalledExactlyOnceWith("c");
  mocks.status = "connecting";
  await act(async () => root.render(<TablePage tab={tab} />));
  expect(button.disabled).toBe(true);
  await act(async () => button.click());
  expect(mocks.connect).toHaveBeenCalledTimes(1);
 } finally { mocks.status = "idle"; await act(async () => root.unmount()); }
});
