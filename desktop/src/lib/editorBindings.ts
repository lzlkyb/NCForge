import { monaco } from "./monacoSetup";
import { bindEditorCommand } from "./editorCommandBinding";
import { bindCustomizableEditorKey } from "./customEditorKeyBinding";
import { organizeImportsCommand } from "./javaActions";
import { runCallHierarchy } from "./callHierarchy";
import { runTypeHierarchy } from "./typeHierarchy";
import { registerRefactorKeys } from "./refactor";
import { openRefactorMenu } from "./refactorMenu";
import { registerExtractParameterKey } from "./refactorParameter";
import { toggleBookmark } from "./bookmarks";
import { setSession } from "./workspaceSession";
import { toggleBreakpointHere } from "./debugSession";
import { registerDebugEditorKeys } from "./debugEditorKeys";
import { previousEditSpot } from "./editHistory";
import { pathOfModel } from "./editorStore";
import { navigate } from "./lang";
import { editorCommand, getKeymap, isTypeHierarchyKey } from "./keymap";
import { toast } from "../components/ui/toast";
import { openNavigation } from "./navigationService";
import { openSurroundMenu } from "./surroundMenu";
import { runMoveStatement } from "./moveStatementAction";
import type { NavigationKind } from "./navigationTargets";

type Editor = ReturnType<typeof monaco.editor.create>;

/**
 * 「包围为」：右键菜单里的那 1 项 + 快捷键，同一个 action 一起给。
 *
 * 两套键位必须分开：Eclipse 方案下 Ctrl+Alt+T 已经给了「重新打开关闭的标签」，
 * 而 Eclipse 原生把 Surround With 放在 Alt+Shift+Z。各沿用各的肌肉记忆，比硬塞
 * 一个统一键更省事。换方案时重建 action，右键菜单右侧的提示才会跟着变。
 *
 * 键位走 `bindCustomizableEditorKey`：设置页改完立即重挂（不用重开编辑器），
 * 这也是它没跟其它键一起用 `bindEditorCommand` 的原因——后者把键码拼进 action id，
 * 换键会留下旧键继续响应。
 */
function registerSurroundAction(editor: Editor): void {
  const remount = bindCustomizableEditorKey(editor, {
    id: "editor.surround",
    actionId: "ncforge.surround",
    label: "包围为…",
    defaults: () => [getKeymap() === "idea" ? "ctrl+alt+t" : "alt+shift+z"],
    contextMenuGroupId: "1_modification",
    contextMenuOrder: 100,
    run: () => openSurroundMenu(),
  });
  window.addEventListener("ncforge-keymap-change", remount);
  editor.onDidDispose(() => window.removeEventListener("ncforge-keymap-change", remount));
}

/**
 * 编辑器创建时一次性注册的快捷键与按键分发。
 *
 * 这块是纯「装配」：不持有组件状态，只依赖 editor 实例和一个 saveNow 回调。
 * 从 EditorPane 抽出来是为了让组件只管实例生命周期、model 切换与清理，
 * 也避免把 80 行键位表塞进一个已经逼近行数上限的文件。
 */
export function registerEditorBindings(editor: Editor, saveNow: () => void) {
  const bind = (key: number, run: () => void, label: string) => bindEditorCommand(editor, key, run, label);
  bind(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void saveNow(), "保存当前文件");
  // Ctrl+Alt+O = 组织导入（IDEA 同键）。走命令而不是 provider：
  // 它是一次性的整文件动作，不是「编辑器要显示什么」。
  bind(
    monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyO,
    () => void organizeImportsCommand(),
    "组织导入",
  );
  // Ctrl+Alt+H = 调用层级（IDEA 同键）。结果落在底部面板的「调用层级」标签。
  bind(
    monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyH,
    () => void runCallHierarchy(),
    "调用层级",
  );
  // 提取类重构（IDEA 同键：Ctrl+Alt+M/V/F/C）。键位与命令面板共用 lib/refactor 里的清单
  registerRefactorKeys(editor);
  // 重构菜单：Eclipse 是 Alt+Shift+T，IDEA 是 Ctrl+Alt+Shift+T，两个都认。
  // 在此之前 14 个重构动作只在命令面板里搜得到，等于「有能力但没有入口」。
  bind(monaco.KeyMod.Alt | monaco.KeyMod.Shift | monaco.KeyCode.KeyT, () => openRefactorMenu(), "重构…");
  bind(
    monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyMod.Shift | monaco.KeyCode.KeyT,
    () => openRefactorMenu(),
    "重构…",
  );
  // 提取参数（受限版，IDEA 同键 Ctrl+Alt+P）
  registerExtractParameterKey(editor);
  // 包围为（Eclipse: Alt+Shift+Z / IDEA: Ctrl+Alt+T）：快捷键与右键菜单项一起注册
  registerSurroundAction(editor);
  // 语句级上下移动：IDEA 原生就是 Ctrl+Shift+Up/Down，两套方案统一用它。
  // Eclipse 里这组键原本是「滚动一行」，放弃它换语句移动是划算的；
  // 行级移动仍是 Monaco 的 Alt+Up/Down（没动），识别不出语句时自动退回去。
  // 键位可在设置页改，改完自动重挂。
  for (const [id, label, dir] of [
    ["editor.moveStatementUp", "上移语句", "up"],
    ["editor.moveStatementDown", "下移语句", "down"],
  ] as const) {
    bindCustomizableEditorKey(editor, {
      id,
      actionId: `ncforge.${id}`,
      label,
      defaults: () => [`ctrl+shift+arrow${dir}`],
      precondition: "editorTextFocus",
      run: () => runMoveStatement(editor, dir),
    });
  }
  // F11 = 加/去书签（IDEA 同键）；Shift+F11 = 打开书签面板
  bind(monaco.KeyCode.F11, () => {
    const model = editor.getModel();
    const pos = editor.getPosition();
    if (!model || !pos) return;
    const path = pathOfModel(model);
    if (!path) {
      toast("jar 内的类不能加书签", "info");
      return;
    }
    const r = toggleBookmark(path, pos.lineNumber, model.getLineContent(pos.lineNumber));
    toast(r === "added" ? `已加书签（第 ${pos.lineNumber} 行）` : "已移除书签", "success");
  }, "切换当前行书签");
  bind(monaco.KeyMod.Shift | monaco.KeyCode.F11, () => setSession({ panelOpen: true, panelTab: "bookmarks" }), "查看书签");
  // Ctrl+F8 = 当前行加/去断点（IDEA 同键）。与书签 F11 互不挤占。
  bind(monaco.KeyMod.CtrlCmd | monaco.KeyCode.F8, () => {
    const model = editor.getModel();
    const pos = editor.getPosition();
    if (!model || !pos) return;
    const path = pathOfModel(model);
    if (!path) {
      toast("jar 内的类不能加断点", "info");
      return;
    }
    const r = toggleBreakpointHere(path, pos.lineNumber);
    toast(r === "added" ? `已加断点（第 ${pos.lineNumber} 行）` : "已移除断点", "success");
  }, "切换当前行断点");
  // 调试步进键：F5–F9 的含义由当前 keymap 决定（见 lib/debugKeys）
  registerDebugEditorKeys(editor);
  // Ctrl+Shift+Backspace = 回到上一个编辑位置（与「后退」不同：它记的是打字，不是跳转）
  bind(
    monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Backspace,
    () => {
      const pos = editor.getPosition();
      const path = editor.getModel() ? pathOfModel(editor.getModel()!) : undefined;
      const spot = previousEditSpot(path && pos ? { path, line: pos.lineNumber } : null);
      if (!spot) {
        toast("没有更早的编辑位置了", "info");
        return;
      }
      navigate({ kind: "file", path: spot.path, line: spot.line, column: 1 });
    },
    "返回上一个编辑位置",
  );
  return editor.onKeyDown(event => {
    if (!editor.hasTextFocus()) return;
    const keymap = getKeymap();
    // 类型层级：两套方案各占一个键。不匹配的键原样放行——Eclipse 下 Ctrl+H 是全工程搜索，
    // 由 App 的 window 监听处理，这里拦住就搜不到了。
    if (isTypeHierarchyKey(event.browserEvent, keymap)) {
      event.preventDefault();
      event.stopPropagation();
      void runTypeHierarchy();
      return;
    }
    const action = editorCommand(event.browserEvent, keymap);
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (action.startsWith("ncforge.navigation.")) void openNavigation(action.slice("ncforge.navigation.".length) as NavigationKind);
    else editor.trigger("ncforge-keymap", action, undefined);
  });
}
