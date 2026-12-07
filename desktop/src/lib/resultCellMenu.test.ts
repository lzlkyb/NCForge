import { beforeEach, expect, it, vi } from "vitest";
import { cellMenuItems, type CellMenuDeps } from "./resultCellMenu";
import { buildResultFrame } from "./dbResultTools";
import type { ColumnMeta } from "./dbApi";
import { quickCopyTransfer } from "./resultTransferQuick";
vi.mock("./resultTransferQuick", () => ({ quickCopyTransfer: vi.fn(async () => true) }));

vi.mock("../components/ui/toast", () => ({ toast: vi.fn() }));

/** 标识符与业务说明分开，SQL 别名保留返回结果的原文。 */
const writeText = vi.fn().mockResolvedValue(undefined);
beforeEach(() => {
  writeText.mockClear();
  vi.mocked(quickCopyTransfer).mockClear();
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});

function deps(name: string, zh?: Record<string, string>): CellMenuDeps {
  const columns = [{ name, type: "VARCHAR2(80)" } as ColumnMeta];
  const rows = [["CK01"]];
  return {
    r: 0, c: 0,
    frame: buildResultFrame({ columns, rows, order: [0], visible: [0], selection: null, zh, table: "T" }),
    bounds: null, order: [0], visible: [0], rows, columns,
    valueAt: () => "CK01",
    select: vi.fn(), setDetail: vi.fn(), setValueFilter: vi.fn(), onFocusCell: vi.fn(),
  };
}

function copyColumnName(d: CellMenuDeps) {
  const item = cellMenuItems(d).find(i => i.label === "复制列名")!;
  item.onSelect!();
  return item;
}

it("有中文备注仍复制真实列名，中文说明有独立入口", () => {
  const item = copyColumnName(deps("CWAREHOUSEID", { cwarehouseid: "仓库" }));
  expect(writeText).toHaveBeenCalledWith("CWAREHOUSEID");
  expect(item.hint).toBe("CWAREHOUSEID");
  cellMenuItems(deps("CWAREHOUSEID", { cwarehouseid: "仓库" })).find(i => i.label === "复制中文说明")!.onSelect();
  expect(writeText).toHaveBeenLastCalledWith("仓库");
});

it("没有中文备注时回落列名原文", () => {
  copyColumnName(deps("CWAREHOUSEID"));
  expect(writeText).toHaveBeenCalledWith("CWAREHOUSEID");
});

it("SQL 中文别名本身就是页面名字，照原样复制", () => {
  const item = copyColumnName(deps("仓库"));
  expect(writeText).toHaveBeenCalledWith("仓库");
  expect(item.hint).toBe("仓库");
});

function selected(): CellMenuDeps {
  const d = deps("CODE"); d.rows = [["A"], ["B"], ["C"], ["D"]]; d.order = [3, 2, 1, 0];
  d.frame = { ...d.frame, data: { columns: d.columns, rows: d.rows }, order: d.order, selection: { anchor: { r: 2, c: 0 }, end: { r: 1, c: 0 } } };
  d.r = 2; d.bounds = { rowStart: 1, rowEnd: 2, colStart: 0, colEnd: 0 };
  d.valueAt = r => d.rows[r][0]; return d;
}
it("选区内复制 IN 和唯一值严格限定选中的行与排序", () => {
  const d = selected(), items = cellMenuItems(d);
  items.find(i => i.label === "复制为 IN 条件（选区）")!.onSelect();
  expect(vi.mocked(quickCopyTransfer).mock.calls[0][0].selection).toEqual(d.frame.selection);
  items.find(i => i.label === "复制唯一值（选区）")!.onSelect();
  expect(vi.mocked(quickCopyTransfer).mock.calls[1][0].order).toEqual([2, 1]);
  expect(d.onFocusCell).not.toHaveBeenCalled();
});
it("恢复本格只恢复右键那一格，恢复选区单独批量调用", () => {
  const d = selected(), reset = vi.fn(), many = vi.fn();
  d.edit = { canEdit: () => true, changed: new Map([["2:0", "X"], ["1:0", "Y"]]), onEdit: vi.fn(), onResetCell: reset, onEditMany: many };
  const items = cellMenuItems(d);
  items.find(i => i.label === "恢复本格数据库原值")!.onSelect();
  expect(reset).toHaveBeenCalledExactlyOnceWith(2, 0); expect(many).not.toHaveBeenCalled();
  items.find(i => i.label === "恢复选区原值（2 格）")!.onSelect();
  expect(many).toHaveBeenCalledExactlyOnceWith([{ row: 2, col: 0, value: "C" }, { row: 1, col: 0, value: "B" }]);
});
it("含只读格的选区不能静默部分设 NULL，原因和数量可见", () => {
  const d = selected(), many = vi.fn();
  d.edit = { canEdit: (_, r) => r === 2, blockedReason: () => "已有行主键不可修改", changed: new Map(), onEdit: vi.fn(), onEditMany: many };
  const item = cellMenuItems(d).find(i => i.label.startsWith("设为 NULL"))!;
  expect(item.label).toContain("1/2 格可改"); expect(item.label).toContain("已有行主键不可修改");
  expect(item.disabled).toBe(true); item.onSelect(); expect(many).not.toHaveBeenCalled();
});
it("选区外右键改为单格，IN 不沿用旧选区", () => {
  const d = selected(); d.r = 0;
  cellMenuItems(d).find(i => i.label === "复制为 IN 条件（选区）")!.onSelect();
  expect(d.onFocusCell).toHaveBeenCalledOnce();
  expect(vi.mocked(quickCopyTransfer).mock.calls[0][0].selection).toEqual({ anchor: { r: 0, c: 0 }, end: { r: 0, c: 0 } });
});
it("只读结果的粘贴置灰并直接说明原因", () => {
  const d = deps("CODE"); d.onPaste = vi.fn();
  const item = cellMenuItems(d).find(i => i.label.startsWith("粘贴"))!;
  expect(item.disabled).toBe(true); expect(item.label).toContain("只读");
});
