// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ResultTable } from "./ResultTable";
import type { Cell } from "../../lib/dbApi";
import { toast } from "../ui/toast";
import { useRowDrafts } from "../../hooks/useRowDrafts";
vi.mock("../ui/toast", () => ({ toast: vi.fn() }));
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
HTMLElement.prototype.scrollTo = () => {};
HTMLElement.prototype.scrollIntoView = () => {};
const columns = ["ID", "CWAREHOUSEID", "LABEL"].map(name => ({ name, type: "VARCHAR2", precision: 80, scale: 0 }));
const original: Cell[][] = [["1", "A", "first"], ["2", "B", "second"], ["3", "C", "third"]];
let host: HTMLDivElement, root: Root;
const writeText = vi.fn(async () => {}), readText = vi.fn(async () => "pasted");
function Fixture({ data = original, locked = false }: { data?: Cell[][]; locked?: boolean }) {
  const [changed, setChanged] = useState(new Map<string, Cell>());
  const drafts = useRowDrafts(data, columns.length);
  const apply = (cells: { row: number; col: number; value: Cell }[]) => setChanged(current => {
    const next = new Map(current);
    cells.forEach(p => { if (p.value === data[p.row]?.[p.col]) next.delete(`${p.row}:${p.col}`); else next.set(`${p.row}:${p.col}`, p.value); });
    return next;
  });
  return <ResultTable columns={columns} rows={drafts.rows!} originalRows={data} meta="fixture" table="T" zh={{ cwarehouseid: "仓库" }} edit={{
    changed, canEdit: c => !locked && c !== 0, blockedReason: () => "已有行主键不可修改", onEdit: (row, col, value) => apply([{ row, col, value }]),
    onEditMany: apply, onResetCell: (row, col) => apply([{ row, col, value: data[row][col] }]),
    onAddRow: () => drafts.add(), rowHistory: { ...drafts.history, enabled: !locked }, rowState: drafts.status, isDraftRow: r => r >= data.length, onDeleteRow: drafts.removeRow, onRestoreRow: drafts.restoreRow,
  }} />;
}
const grid = () => host.querySelector<HTMLElement>('[role="grid"]')!;
const cell = (r: number, c: number) => host.querySelector<HTMLElement>(`#dbx-cell-${r}-${c}`)!;
const key = (key: string, options: KeyboardEventInit = {}) => act(() => grid().dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key, ...options })));
const select = (r: number, c: number) => act(() => cell(r, c).dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })));
const context = (element: Element) => act(() => element.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 30, clientY: 50 })));
const item = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(el => el.textContent?.startsWith(label))!;
const clickItem = async (label: string) => act(async () => item(label).click());
async function edit(value: string) {
  select(0, 1); key("F2"); const input = host.querySelector<HTMLInputElement>(".dbx-gedit")!;
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
  act(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
}
beforeEach(() => {
  vi.clearAllMocks(); localStorage.clear();
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText, readText } });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  act(() => root.render(<Fixture />));
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

it("0 行仍可从列头复制真实列名和说明，不能复制不存在的数据", async () => {
  act(() => root.render(<Fixture data={[]} />));
  context(host.querySelectorAll('[role="columnheader"]')[2]);
  expect(item("复制本列数据").disabled).toBe(true);
  await clickItem("复制列名"); expect(writeText).toHaveBeenCalledWith("CWAREHOUSEID");
  context(host.querySelectorAll('[role="columnheader"]')[2]); await clickItem("复制中文说明");
  expect(writeText).toHaveBeenLastCalledWith("仓库");
});
it("Esc 保留已确认草稿；Ctrl+Z 和 Ctrl+Y 撤销重做同一输入", async () => {
  await edit("changed"); key("Escape"); expect(cell(0, 1).textContent).toBe("changed");
  key("z", { ctrlKey: true }); expect(cell(0, 1).textContent).toBe("A");
  key("y", { ctrlKey: true }); expect(cell(0, 1).textContent).toBe("changed");
  context(cell(0, 1)); await clickItem("恢复本格数据库原值"); expect(cell(0, 1).textContent).toBe("A");
  key("z", { ctrlKey: true }); expect(cell(0, 1).textContent).toBe("changed");
});
it("菜单复制为复用高级复制且冻结被选中范围", async () => {
  select(0, 1); key("ArrowDown", { shiftKey: true }); context(cell(0, 1));
  expect(item("复制 2 个单元格")).toBeDefined(); await clickItem("复制为…");
  const dialog = document.querySelector('[role="dialog"][aria-label="高级复制"]');
  expect(dialog).not.toBeNull(); expect(dialog!.textContent).toContain("CWAREHOUSEID");
});
it("行号范围内右键保留多行，批量删除一次撤销重做且不写数据库", async () => {
  const heads = host.querySelectorAll('[role="rowheader"]');
  act(() => heads[0].dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
  act(() => heads[1].dispatchEvent(new MouseEvent("mousedown", { bubbles: true, shiftKey: true })));
  context(heads[0]); expect(item("复制行（2 行）")).toBeDefined();
  await clickItem("删除选中 2 行"); expect(host.querySelectorAll('.dbx-grow[data-state="deleted"]')).toHaveLength(2);
  grid().focus(); key("z", { ctrlKey: true }); expect(host.querySelectorAll('.dbx-grow[data-state="deleted"]')).toHaveLength(0);
  key("y", { ctrlKey: true }); expect(host.querySelectorAll('.dbx-grow[data-state="deleted"]')).toHaveLength(2);
});
it("菜单和异步粘贴在结果变化后失效，旧坐标不会修改新结果", async () => {
  let resolve!: (value: string) => void; readText.mockImplementationOnce(() => new Promise<string>(done => { resolve = done; }));
  select(0, 1); context(cell(0, 1)); await clickItem("粘贴");
  const data = original.map(row => [...row]); data[0][1] = "fresh";
  act(() => root.render(<Fixture data={data} />));
  await act(async () => resolve("old clipboard")); expect(cell(0, 1).textContent).toBe("fresh");
  expect(toast).toHaveBeenCalledWith("结果或选区已变化，请重新选择粘贴位置", "info");
  context(cell(0, 1)); expect(item("复制")).toBeDefined();
  act(() => root.render(<Fixture data={original} />)); expect(document.querySelector('[role="menu"]')).toBeNull();
});
it("写回锁定使已打开菜单和等待中的粘贴失效", async () => {
  context(cell(0, 1)); act(() => root.render(<Fixture locked />));
  expect(document.querySelector('[role="menu"]')).toBeNull();
  act(() => root.render(<Fixture />));
  let resolve!: (value: string) => void; readText.mockImplementationOnce(() => new Promise<string>(done => { resolve = done; }));
  select(0, 1); context(cell(0, 1)); await clickItem("粘贴");
  act(() => root.render(<Fixture locked />)); await act(async () => resolve("stale"));
  expect(cell(0, 1).textContent).toBe("A");
});
it("剪贴板受限时说明 Ctrl+V，新增草稿没有原值复制入口", async () => {
  readText.mockRejectedValueOnce(new Error("permission"));
  select(0, 1); context(cell(0, 1)); await clickItem("粘贴");
  expect(toast).toHaveBeenCalledWith("无法读取剪贴板，请回到网格按 Ctrl+V 粘贴", "warning", { key: "db-paste" });
  context(host.querySelector('[role="rowheader"]')!); await clickItem("新增行");
  context(cell(3, 1)); expect(item("复制数据库原值").disabled).toBe(true);
});
it("列头不能隐藏最后一列，管理列能找回已隐藏列", async () => {
  context(host.querySelectorAll('[role="columnheader"]')[2]); await clickItem("隐藏本列");
  context(host.querySelectorAll('[role="columnheader"]')[2]); await clickItem("隐藏本列");
  context(host.querySelectorAll('[role="columnheader"]')[1]); expect(item("隐藏本列").disabled).toBe(true);
  await clickItem("管理列…");
  const label = document.querySelector<HTMLLabelElement>('label[title="CWAREHOUSEID · 仓库"]')!;
  expect(label).not.toBeNull(); act(() => label.querySelector<HTMLInputElement>('input')!.click());
  expect(host.querySelectorAll('[role="columnheader"]')).toHaveLength(3);
});
it("行号 Shift+Enter 只扩展整行选择，不触发单元格大文本编辑", () => {
  select(0, 1);
  const head = host.querySelector('[role="rowheader"]')!;
  act(() => head.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter", shiftKey: true })));
  expect(host.querySelector('.dbx-textedit')).toBeNull();
});
it("行号保有焦点时 Ctrl+C 复制选中行", async () => {
  const head = host.querySelector<HTMLElement>('[role="rowheader"]')!;
  act(() => head.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })));
  await act(async () => {
    head.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "c", ctrlKey: true }));
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("1\tA\tfirst"));
  });
});
