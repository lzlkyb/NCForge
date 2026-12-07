import { useEffect, useState } from "react";
import { useGridEditing } from "./useGridEditing";
import { useGridCellOpen } from "./useGridCellOpen";
import { useGridTyping } from "./useGridTyping";
import type { CellPos } from "../components/db/gridEdit";
import type { ColumnMeta } from "../lib/dbApi";

/** Coordinate the ordinary editor, fixed full-value target and paste confirmation. */
export function useGridEditor(options: Parameters<typeof useGridEditing>[0] & {
  columns: ColumnMeta[]; sel: CellPos | null; bounds: Parameters<typeof useGridTyping>[0]["bounds"];
  onDetail?: () => void; blockedHint?: string;
}) {
  const { rows, order, visible, edit, onSel, reveal, boxRef, columns, sel, bounds, onDetail, blockedHint } = options;
  // 编辑态（进入 / 提交并移动 / 取消）抽到 hook：表页与 SQL 结果页共用同一套键盘语义。
  const { editing, valueAt, startEdit: beginEdit, setValue, restoreValue, commit: commitEdit, cancel: cancelEdit, tab: tabEdit } =
    useGridEditing({ rows, order, visible, edit, onSel, reveal, boxRef });
  /**
   * 活动格输入与 Shift+Enter 完整值编辑（口径说明见 `useGridTyping`）。
   * 弹层开着的时候不再渲染网格里的编辑 input（`GridRows`），autoFocus 不会互相抢。
   */
  const [textOpen, setTextOpen] = useState(false);
  const [editHint, setEditHint] = useState("");
  useEffect(() => { if (!editing) setTextOpen(false); }, [editing]);
  // 双击分流（鼠标专用）：普通格编辑；显示不全的长文本进大文本框 / 详情。口径见 hook。
  const openCellEdit = useGridCellOpen({ valueAt, beginEdit, edit, onSel, onDetail, blockedHint,
    onExpand: () => setTextOpen(true), onBlocked: setEditHint });
  const startEdit = (pos: CellPos, fromMouse = false) => {
    if (textOpen && editing) {
      onSel(editing.pos);
      if (pos.r !== editing.pos.r || pos.c !== editing.pos.c) setEditHint("请先应用或取消当前完整值编辑，再编辑其他单元格。");
      return;
    }
    openCellEdit(pos, fromMouse);
  };
  const { typeInto, openTextEditor, paste, pastePlan, pasteStale, applyPaste, cancelPaste } = useGridTyping({ sel, edit, bounds, rows, columns, order, visible, beginEdit, startEdit });
  const openText = () => { if (openTextEditor()) setTextOpen(true); };
  return { editing, valueAt, setValue, restoreValue, commitEdit, cancelEdit, tabEdit, textOpen, setTextOpen, editHint, setEditHint, startEdit, typeInto, openText, paste, pastePlan, pasteStale, applyPaste, cancelPaste };
}
