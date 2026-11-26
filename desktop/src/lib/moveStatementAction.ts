// 语句级上下移动的编辑器入口。
//
// 单独一层是为了让 `moveStatement.ts` 保持纯函数：扫描、边界判定、交换都不碰
// Monaco，单测可以直接喂字符串。这里只负责「取模型 → 算 → 一次性替换 → 放光标」。
import { monaco } from "./monacoSetup";
import { currentEditor } from "./editorActions";
import { registerCommands } from "./commandRegistry";
import { moveStatement } from "./moveStatement";
import { toast } from "../components/ui/toast";

type Editor = ReturnType<typeof monaco.editor.create>;

export function runMoveStatement(editor: Editor, dir: "up" | "down"): void {
  const model = editor.getModel();
  const selection = editor.getSelection();
  if (!model || !selection || model.isDisposed()) return;
  const from = selection.startLineNumber - 1;
  // 拖选到下一行行首时末行不算选中，与包围的裁剪口径一致
  const rawTo = selection.endLineNumber - 1;
  const to = selection.endColumn === 1 && rawTo > from ? rawTo - 1 : rawTo;
  const result = moveStatement(model.getLinesContent(), from, to, dir);

  if (!result.ok) {
    if (result.reason === "boundary") {
      toast(dir === "up" ? "已经在代码块顶部，不能再上移" : "已经在代码块底部，不能再下移", "info");
      return;
    }
    // 非完整语句（空行、半截表达式）：退回 Monaco 的行级移动，至少不让按键失效
    editor.trigger("ncforge", dir === "up" ? "editor.action.moveLinesUpAction" : "editor.action.moveLinesDownAction", undefined);
    return;
  }

  const move = result.move;
  const range = new monaco.Range(move.from + 1, 1, move.to + 1, model.getLineMaxColumn(move.to + 1));
  editor.pushUndoStop();
  editor.executeEdits("ncforge.move-statement", [{ range, text: move.text.join("\n"), forceMoveMarkers: true }]);
  editor.pushUndoStop();
  const column = Math.min(selection.startColumn, model.getLineMaxColumn(move.cursor + 1));
  editor.setPosition({ lineNumber: move.cursor + 1, column });
  editor.revealLineInCenterIfOutsideViewport(move.cursor + 1);
  editor.focus();
}

export function registerMoveStatementCommands(): () => void {
  const run = (dir: "up" | "down") => {
    const editor = currentEditor();
    if (editor) runMoveStatement(editor, dir);
  };
  return registerCommands([
    { id: "editor.moveStatementUp", title: "上移语句", run: () => run("up") },
    { id: "editor.moveStatementDown", title: "下移语句", run: () => run("down") },
  ]);
}
