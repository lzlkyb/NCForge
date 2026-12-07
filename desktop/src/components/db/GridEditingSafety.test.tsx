// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ResultGrid } from "./ResultGrid";
import type { Cell } from "../../lib/dbApi";
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
HTMLElement.prototype.scrollIntoView = () => {};
const columns = [{ name: "NAME", type: "VARCHAR2", precision: 40, scale: 0 }];
const rows = [["A"], ["B"]];
let root: Root, host: HTMLDivElement;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
function Harness({ data = rows, edited }: { data?: Cell[][]; edited: (r: number, c: number, v: Cell) => void }) {
  const [sel, setSel] = useState({ r: 0, c: 0 });
  return <><button id="before">before</button><div><ResultGrid columns={columns} rows={data} order={data.map((_, i) => i)} sort={null} onSort={() => {}}
    sel={sel} onSel={setSel} selection={{ anchor: sel, end: sel }} visible={[0]} frozen={[]} widthOverrides={{}} onWidths={() => {}}
    edit={{ changed: new Map(), canEdit: () => true, onEdit: edited }} /></div><button id="after">after</button></>;
}
function key(el: Element, key: string, options: KeyboardEventInit = {}) {
  act(() => { el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options })); });
}
function inputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  act(() => { Object.getOwnPropertyDescriptor(el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value")!.set!.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); });
}
it("完整值打开后双击另一格不更换编辑目标或把文本写到另一格", () => {
  const edited = vi.fn(); act(() => root.render(<Harness edited={edited} />));
  key(host.querySelector('[role="grid"]')!, "Enter", { shiftKey: true });
  inputValue(host.querySelector("textarea")!, "A edited");
  act(() => { host.querySelector("#dbx-cell-1-0")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
  expect(host.querySelector("textarea")!.value).toBe("A edited");
  act(() => { [...host.querySelectorAll("button")].find(b => b.textContent === "应用到草稿")!.click(); });
  expect(edited).toHaveBeenCalledExactlyOnceWith(0, 0, "A edited");
});
it("关闭完整值回到原格输入并能继续取消", () => {
  const edited = vi.fn(); act(() => root.render(<Harness edited={edited} />));
  key(host.querySelector('[role="grid"]')!, "Enter", { shiftKey: true });
  act(() => { host.querySelector("#dbx-cell-1-0")!.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true })); });
  key(host.querySelector("textarea")!, "Escape");
  const input = host.querySelector<HTMLInputElement>(".dbx-gedit")!;
  expect(input).not.toBeNull(); expect(input.value).toBe("A");
  expect(host.querySelector('[role="grid"]')!.getAttribute("aria-activedescendant")).toBe("dbx-cell-0-0");
  key(input, "Escape"); expect(edited).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(host.querySelector('[role="grid"]'));
});
it("续取追加原行不丢掉输入，换结果仍拒绝旧格写入", () => {
  const edited = vi.fn(); act(() => root.render(<Harness edited={edited} />));
  key(host.querySelector('[role="grid"]')!, "F2"); inputValue(host.querySelector("input")!, "typed");
  act(() => root.render(<Harness edited={edited} data={[...rows, ["C"]]} />));
  key(host.querySelector("input")!, "Enter"); expect(edited).toHaveBeenCalledWith(0, 0, "typed");
  edited.mockClear(); key(host.querySelector('[role="grid"]')!, "F2");
  inputValue(host.querySelector("input")!, "stale");
  act(() => root.render(<Harness edited={edited} data={[["different"]]} />));
  act(() => { host.querySelector('[role="grid"]')!.dispatchEvent(new Event("ncforge-grid-flush")); });
  expect(edited).not.toHaveBeenCalled();
});
it.each([false, true])("边界 Tab 可以离开网格（反向=%s）", backwards => {
  act(() => root.render(<Harness edited={vi.fn()} />));
  const layout = vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
  key(host.querySelector('[role="grid"]')!, "F2");
  key(host.querySelector("input")!, "Tab", { shiftKey: backwards });
  expect(document.activeElement).toBe(host.querySelector(backwards ? "#before" : "#after"));
  layout.mockRestore();
});
