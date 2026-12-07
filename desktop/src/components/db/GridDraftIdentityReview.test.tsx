// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ResultGrid } from "./ResultGrid";
import { DbWritebackDialog } from "./DbWritebackDialog";
import { useRowDrafts } from "../../hooks/useRowDrafts";
import { insertChange } from "../../lib/dbOptimisticEdit";
import type { Cell } from "../../lib/dbApi";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
HTMLElement.prototype.scrollIntoView = () => {};
const columns = [{ name: "ID", type: "NUMBER", precision: 0, scale: 0 }, { name: "NAME", type: "VARCHAR2", precision: 40, scale: 0 }];
const base: Cell[][] = [];
let host: HTMLDivElement, root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
function Harness({ submit }: { submit: (rows: Cell[][]) => void }) {
  const drafts = useRowDrafts(base, 2);
  const [open, setOpen] = useState(false);
  const rows = drafts.rows!;
  const changes = drafts.drafts.flatMap((draft, row) => draft.values.size ? [insertChange("DEMO", columns, draft.values, row)] : []);
  return <div className="dbx-result-table"><div><ResultGrid columns={columns} rows={rows} order={rows.map((_, i) => i)} sort={null} onSort={() => {}}
    sel={{ r: 0, c: 1 }} onSel={() => {}} selection={null} visible={[0, 1]} frozen={[]} widthOverrides={{}} onWidths={() => {}}
    edit={{ changed: new Map(), canEdit: () => true, onEdit: drafts.setCell, rowIdentity: r => drafts.drafts[r]?.id }} /></div>
    <button onClick={() => drafts.add(new Map([[0, "1"]]))}>seed</button><button onClick={() => drafts.add()}>add</button>
    <button onClick={() => drafts.removeRow(0)}>remove</button><button onClick={() => setOpen(true)}>review</button>
    <DbWritebackDialog open={open} changes={changes} columns={columns} rows={rows} pk={["ID"]} saving={false}
      onUndo={() => {}} onUndoAll={() => {}} onClose={() => setOpen(false)} onSubmit={() => submit(rows)} />
  </div>;
}
const click = (label: string) => act(() => { [...host.querySelectorAll("button")].find(b => b.textContent === label)!.click(); });
function type(value: string) {
  const input = host.querySelector("textarea")!;
  act(() => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
}
function openEditor() {
  act(() => { host.querySelector('[role="grid"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true })); });
  type("latest");
}
it("新增空白草稿不丢掉原草稿未应用输入，必须复核更新后的 INSERT", () => {
  const submit = vi.fn(); act(() => root.render(<Harness submit={submit} />));
  click("seed"); click("review"); openEditor(); click("add");
  click("写回 1 行");
  expect(submit).not.toHaveBeenCalled();
  expect(host.textContent).toContain("输入已同步到复核，请核对后再次点击写回");
  click("写回 1 行"); expect(submit).toHaveBeenCalledExactlyOnceWith([["1", "latest"], [null, null]]);
});
it("编辑目标已删除时保留输入并阻止旧复核写回", () => {
  const submit = vi.fn(); act(() => root.render(<Harness submit={submit} />));
  click("seed"); click("seed"); click("review"); openEditor(); click("remove");
  click("写回 1 行");
  expect(submit).not.toHaveBeenCalled();
  expect(host.querySelector("textarea")!.value).toBe("latest");
  expect(host.textContent).toContain("编辑目标已变化，请先取消当前输入再重新复核");
});
it("唯一草稿被移除后应用仍保留可见输入，取消能清理失效编辑", () => {
  act(() => root.render(<Harness submit={vi.fn()} />));
  click("seed"); openEditor(); click("remove"); click("应用到草稿");
  expect(host.querySelector("textarea")?.value).toBe("latest");
  click("取消"); expect(host.querySelector("textarea,.dbx-gedit")).toBeNull();
  click("seed"); openEditor(); expect(host.querySelector("textarea")!.value).toBe("latest");
});
