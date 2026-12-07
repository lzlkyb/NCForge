import { expect, it, vi } from "vitest";
import { rowMenuItems } from "./resultRowMenu";
import { qualifiedDbName } from "./dbObjectNames";
import { buildResultFrame } from "./dbResultTools";
import type { GridEdit } from "../components/db/gridEdit";

it("行菜单对正常行标记删除，对已删除和新增提供独立恢复入口", () => {
  const edit: GridEdit = { changed: new Map(), onEdit: vi.fn(), canEdit: () => true, onRowsAction: vi.fn(), onDeleteRow: vi.fn(), onRestoreRow: vi.fn(), rowState: r => r === 1 ? "deleted" : r === 2 ? "added" : undefined, isDraftRow: r => r === 2 };
  const frame = buildResultFrame({ columns: [{ name: "ID", type: "NUMBER", precision: 0, scale: 0 }], rows: [[1], [2], [null]], order: [2, 0, 1], visible: [0], selection: null, table: "T" });
  const items = rowMenuItems(frame, [2, 0, 1], edit);
  items.find(i => i.label === "删除选中 1 行（仅标记）")!.onSelect();
  expect(edit.onRowsAction).toHaveBeenCalledWith([0], "delete");
  items.find(i => i.label === "取消删除（1 行）")!.onSelect();
  expect(edit.onRowsAction).toHaveBeenCalledWith([1], "restore");
  items.find(i => i.label === "撤销新增（1 行）")!.onSelect();
  expect(edit.onRowsAction).toHaveBeenLastCalledWith([2], "restore");
});
it("限定对象名独立引用每段，保留大小写和标识符中的点、引号", () => {
  expect(qualifiedDbName("Mixed.Owner", 'a"b', "列 名")).toBe('"Mixed.Owner"."a""b"."列 名"');
});
