// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { useGridUndo } from "./useGridUndo";
import type { Cell } from "../lib/dbApi";
import { useRowDrafts } from "./useRowDrafts";
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
const rows: Cell[][] = [[1, "A", "B"]];
let latest: ReturnType<typeof useGridUndo>, root: Root, host: HTMLDivElement;
function Probe({ data = rows, saving = false }: { data?: Cell[][]; saving?: boolean }) {
  const [changed, setChanged] = useState(new Map<string, Cell>());
  latest = useGridUndo({ changed, canEdit: () => !saving, onEdit: (r, c, value) => setChanged(current => new Map(current).set(r + ":" + c, value)),
    onEditMany: cells => setChanged(current => {
      const next = new Map(current);
      for (const cell of cells) {
        const key = cell.row + ":" + cell.col;
        if (cell.value === data[cell.row]?.[cell.col]) next.delete(key); else next.set(key, cell.value);
      }
      return next;
    }) }, data);
  return null;
}
beforeEach(() => { host = document.createElement("div"); root = createRoot(host); act(() => root.render(<Probe />)); });
afterEach(() => { act(() => root.unmount()); });
it("多格粘贴或填充作为一次本地操作撤销，保留更早的输入", () => {
  act(() => latest.edit!.onEdit(0, 1, "earlier"));
  act(() => latest.edit!.onEditMany!([{ row: 0, col: 1, value: "fill" }, { row: 0, col: 2, value: "fill" }]));
  expect(latest.canUndo).toBe(true);
  act(() => latest.undo()); expect([...latest.edit!.changed]).toEqual([["0:1", "earlier"]]);
  act(() => latest.undo()); expect(latest.edit!.changed.size).toBe(0);
  expect(latest.canUndo).toBe(false);
});
it("换结果后不能通过撤销修改新的结果，保存期间也不能撤销", () => {
  act(() => latest.edit!.onEdit(0, 1, "edited"));
  act(() => root.render(<Probe saving />)); expect(latest.canUndo).toBe(false);
  act(() => root.render(<Probe data={[[1, "new", "B"]]} />));
  expect(latest.canUndo).toBe(false); act(() => latest.undo());
  expect(latest.edit!.changed.get("0:1")).toBe("edited");
});
it("输入同值不会产生伪撤销记录，追加原行后仍能撤销", () => {
  act(() => latest.edit!.onEditMany!([{ row: 0, col: 1, value: "A" }])); expect(latest.canUndo).toBe(false);
  act(() => latest.edit!.onEdit(0, 1, "edited"));
  act(() => root.render(<Probe data={[...rows, [2, "C", "D"]]} />));
  expect(latest.canUndo).toBe(true); act(() => latest.undo()); expect(latest.edit!.changed.size).toBe(0);
});
it("批量修改可以一次撤销和重做，新编辑清空重做", () => {
  act(() => latest.edit!.onEditMany!([{ row: 0, col: 1, value: "X" }, { row: 0, col: 2, value: "Y" }]));
  act(() => latest.undo()); expect(latest.canRedo).toBe(true);
  act(() => latest.redo()); expect([...latest.edit!.changed]).toEqual([["0:1", "X"], ["0:2", "Y"]]);
  act(() => latest.undo()); act(() => latest.edit!.onEdit(0, 1, "new"));
  expect(latest.canRedo).toBe(false);
});

function RowProbe() {
  const drafts = useRowDrafts(rows, 3);
  latest = useGridUndo({ canEdit: () => true, changed: new Map(), onEdit: drafts.setCell,
    onEditMany: cells => cells.forEach(cell => drafts.setCell(cell.row, cell.col, cell.value)),
    onAddRow: () => drafts.add(), onCloneRow: () => drafts.add(new Map([[1, "clone"]])),
    onDeleteRow: drafts.removeRow, onRestoreRow: drafts.restoreRow, rowHistory: drafts.history,
    rowState: drafts.status, rowIdentity: r => r >= rows.length ? drafts.drafts[r - rows.length]?.id : rows[r],
  }, drafts.rows!);
  return null;
}
it("新增、批量删除、恢复的行草稿进入同一个可重做历史", () => {
  act(() => root.render(<RowProbe />));
  act(() => latest.edit!.onAddRow!()); act(() => latest.edit!.onAddRow!());
  const ids = latest.edit!.rowHistory!.snapshot.drafts.map(r => r.id);
  act(() => latest.edit!.onRowsAction!([1, 2], "restore"));
  expect(latest.edit!.rowHistory!.snapshot.drafts).toHaveLength(0);
  act(() => latest.undo()); expect(latest.edit!.rowHistory!.snapshot.drafts.map(r => r.id)).toEqual(ids);
  act(() => latest.redo()); expect(latest.edit!.rowHistory!.snapshot.drafts).toHaveLength(0);
  act(() => latest.edit!.onRowsAction!([0], "delete"));
  expect(latest.edit!.rowState!(0)).toBe("deleted");
  act(() => latest.undo()); expect(latest.edit!.rowState!(0)).toBeUndefined();
});
