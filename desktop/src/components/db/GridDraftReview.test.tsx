// @vitest-environment jsdom
import { act, useMemo, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ResultGrid } from "./ResultGrid";
import { useSaveShortcut } from "../../hooks/useSaveShortcut";
import { optimisticChanges } from "../../lib/dbOptimisticEdit";
import { DbWritebackDialog } from "./DbWritebackDialog";
import type { Cell } from "../../lib/dbApi";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
HTMLElement.prototype.scrollIntoView = () => {};
const columns = [{ name: "ID", type: "NUMBER", precision: 0, scale: 0 }, { name: "NAME", type: "VARCHAR2", precision: 40, scale: 0 }];
const rows = [[1, "original"]], order = [0], visible = [0, 1];
let root: Root, host: HTMLDivElement;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
function Harness({ review, submit }: { review: (value: Cell) => void; submit?: (value: Cell) => void }) {
  const [changed, setChanged] = useState(new Map<string, Cell>());
  const [open, setOpen] = useState(false);
  const changes = useMemo(() => optimisticChanges("DEMO", columns, rows, ["ID"], changed), [changed]);
  const openReview = useSaveShortcut(() => { review(changed.get("0:1") ?? null); setOpen(true); }, true, "test", changed.size > 0);
  return <div className="dbx-result-table" data-result-edit-owner="test"><div className="dbx-rbody">
    <ResultGrid columns={columns} rows={rows} order={order} sort={null} onSort={() => {}} sel={{ r: 0, c: 1 }} onSel={() => {}}
      selection={{ anchor: { r: 0, c: 1 }, end: { r: 0, c: 1 } }} visible={visible} frozen={[]} widthOverrides={{}} onWidths={() => {}}
      edit={{ canEdit: c => c === 1, changed, onEdit: (r, c, value) => setChanged(new Map([[r + ":" + c, value]])) }} />
    </div><button onClick={openReview}>复核</button>
    {submit && <DbWritebackDialog open={open} changes={changes} columns={columns} rows={rows} pk={["ID"]} saving={false}
      onUndo={() => {}} onUndoAll={() => setChanged(new Map())} onClose={() => setOpen(false)} onSubmit={() => submit(changed.get("0:1") ?? null)} />}
  </div>;
}
const key = (el: Element, key: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key, ...init });
  act(() => { el.dispatchEvent(event); }); return event;
};
function inputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  act(() => { Object.getOwnPropertyDescriptor(el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value")!.set!.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); });
}
it("没有既有草稿也能 Ctrl+S 复核最新格内输入", () => {
  const review = vi.fn(); act(() => root.render(<Harness review={review} />));
  key(host.querySelector('[role="grid"]')!, "F2");
  const input = host.querySelector<HTMLInputElement>(".dbx-gedit")!; inputValue(input, "latest");
  expect(key(input, "s", { ctrlKey: true }).defaultPrevented).toBe(true);
  expect(review).toHaveBeenCalledExactlyOnceWith("latest");
});
it("Ctrl+S 包含尚未点击应用的完整值文本，保留换行", () => {
  const review = vi.fn(); act(() => root.render(<Harness review={review} />));
  key(host.querySelector('[role="grid"]')!, "Enter", { shiftKey: true });
  const input = host.querySelector<HTMLTextAreaElement>("textarea")!; inputValue(input, "new\nvalue");
  key(input, "s", { ctrlKey: true });
  expect(review).toHaveBeenCalledExactlyOnceWith("new\nvalue");
  expect(host.querySelector("textarea")).toBeNull();
});
it("无修改时不接管保存，也不会打开空复核", () => {
  const review = vi.fn(); act(() => root.render(<Harness review={review} />));
  expect(key(host.querySelector('[role="grid"]')!, "s", { ctrlKey: true }).defaultPrevented).toBe(false);
  expect(review).not.toHaveBeenCalled();
});
it.each([false, true])("写回前同步复核期间的新输入并要求重新确认，完整值=%s", full => {
  const submit = vi.fn(); act(() => root.render(<Harness review={() => {}} submit={submit} />));
  const grid = host.querySelector('[role="grid"]')!;
  key(grid, "F2"); inputValue(host.querySelector<HTMLInputElement>(".dbx-gedit")!, "reviewed");
  key(host.querySelector(".dbx-gedit")!, "Enter");
  act(() => { [...host.querySelectorAll("button")].find(button => button.textContent === "复核")!.click(); });
  key(grid, full ? "Enter" : "F2", { shiftKey: full });
  inputValue(host.querySelector<HTMLInputElement | HTMLTextAreaElement>(full ? "textarea" : ".dbx-gedit")!, "latest");
  const write = () => [...host.querySelectorAll("button")].find(button => button.textContent?.includes("写回 1 行"))!;
  act(() => { write().click(); });
  expect(submit).not.toHaveBeenCalled();
  expect(host.textContent).toContain("输入已同步到复核，请核对后再次点击写回");
  expect(host.querySelector("textarea,.dbx-gedit")).toBeNull();
  act(() => { write().click(); });
  expect(submit).toHaveBeenCalledExactlyOnceWith("latest");
});
