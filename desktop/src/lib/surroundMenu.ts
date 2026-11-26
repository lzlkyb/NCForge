// 「包围为」的入口与状态：一个极小的 store + 一次纯文本编辑。
//
// 不依赖语言服务：Surround With 是纯文本变换，jdt.ls 没就绪时也应该能用
// （重构菜单要等索引，包围不需要——用户常常先写半截再包一层）。
import { useSyncExternalStore } from "react";
import { monaco } from "./monacoSetup";
import { currentEditor, currentSelection } from "./editorActions";
import { registerCommands } from "./commandRegistry";
import { selectedLines, surroundLines, type SurroundId } from "./surround";
import { toast } from "../components/ui/toast";

type Editor = ReturnType<typeof monaco.editor.create>;

/** 浮层锚点（视口坐标）：当前行的上下沿 + 编辑区内容左边缘。 */
export interface SurroundAnchor {
  left: number;
  top: number;
  bottom: number;
}

interface State {
  open: boolean;
  anchor: SurroundAnchor | null;
}

let state: State = { open: false, anchor: null };
const listeners = new Set<() => void>();
function publish(next: State): void {
  state = next;
  for (const fn of listeners) fn();
}
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
};
export const useSurroundMenu = () => useSyncExternalStore(subscribe, () => state, () => state);

export function closeSurroundMenu(): void {
  if (state.open) publish({ open: false, anchor: null });
}

function anchorOf(editor: Editor): SurroundAnchor | null {
  const dom = editor.getDomNode();
  const position = editor.getPosition();
  if (!dom || !position) return null;
  const box = dom.getBoundingClientRect();
  const layout = editor.getLayoutInfo();
  const lineHeight = editor.getOption(monaco.editor.EditorOption.lineHeight);
  const top = box.top + editor.getTopForLineNumber(position.lineNumber) - editor.getScrollTop();
  return { left: box.left + layout.contentLeft, top, bottom: top + lineHeight };
}

/**
 * 唯一入口（快捷键 / 右键「包围为…」/ 命令面板）。
 *
 * 再按一次同一个键是关闭：用户按错文件时第一反应是再按一次，而不是找 Esc。
 */
export function openSurroundMenu(): void {
  if (state.open) {
    closeSurroundMenu();
    return;
  }
  const editor = currentEditor();
  const selection = currentSelection();
  if (!editor || !selection) {
    toast("先把光标放到要包围的代码上", "info");
    return;
  }
  if (selection.readOnly) {
    toast("只读文件不能包围", "info");
    return;
  }
  if (selection.model.getLanguageId() !== "java") {
    toast("包围为只对 Java 文件生效", "info");
    return;
  }
  publish({ open: true, anchor: anchorOf(editor) });
}

/**
 * 执行包围，并选中模板里的占位符（`COND` / `N`），用户可以立刻输入条件。
 *
 * 整段替换只覆盖选区那几行：选区外的折叠状态、光标、滚动都不动。前后各一次
 * `pushUndoStop` 让「包一层」成为单个撤销单元——否则 Ctrl+Z 会把花括号和内层缩进
 * 拆成两次撤销，用户要按两下才回到原样。
 */
export function runSurround(id: SurroundId): void {
  const editor = currentEditor();
  const selection = currentSelection();
  closeSurroundMenu();
  if (!editor || !selection || selection.readOnly) return;
  const model = selection.model;
  const { start, end } = selectedLines(selection.start, selection.end, selection.empty);
  const wrapped = surroundLines(model.getLinesContent(), start - 1, end - 1, id);
  if (!wrapped.lines.length) return;
  const text = wrapped.lines.slice(wrapped.start, wrapped.end + 1).join("\n");
  const range = new monaco.Range(start, 1, end, model.getLineMaxColumn(end));
  editor.pushUndoStop();
  editor.executeEdits("ncforge.surround", [{ range, text, forceMoveMarkers: true }]);
  editor.pushUndoStop();
  if (wrapped.placeholder) {
    const spot = wrapped.placeholder;
    editor.setSelection(new monaco.Selection(spot.line, spot.column, spot.line, spot.column + spot.length));
  }
  editor.focus();
}

export function registerSurroundCommand(): () => void {
  return registerCommands([{ id: "surround.menu", title: "包围为…", run: openSurroundMenu }]);
}
