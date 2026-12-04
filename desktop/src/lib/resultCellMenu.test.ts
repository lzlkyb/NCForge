import { beforeEach, expect, it, vi } from "vitest";
import { cellMenuItems, type CellMenuDeps } from "./resultCellMenu";
import { buildResultFrame } from "./dbResultTools";
import type { ColumnMeta } from "./dbApi";

vi.mock("../components/ui/toast", () => ({ toast: vi.fn() }));

/** 「复制列名」按页面看到的名字走：有中文备注给中文，没有才给列名原文。 */
const writeText = vi.fn().mockResolvedValue(undefined);
beforeEach(() => {
  writeText.mockClear();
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

it("有中文备注时复制页面上的中文名，菜单上直接写明会复制什么", () => {
  const item = copyColumnName(deps("CWAREHOUSEID", { cwarehouseid: "仓库" }));
  expect(writeText).toHaveBeenCalledWith("仓库");
  expect(item.hint).toBe("仓库");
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
