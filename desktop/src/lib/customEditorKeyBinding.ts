import { monaco } from "./monacoSetup";
import { BINDINGS_EVENT, getBindingOverride } from "./keybindings";
import { chordToMonacoKey } from "./chordMonacoKey";

type Editor = ReturnType<typeof monaco.editor.create>;

interface CustomKeySpec {
  /** 设置页存的绑定 id（`lib/keybindings` 里那把）。 */
  id: string;
  /** Monaco action id，要稳定且唯一——重挂时按它覆盖。 */
  actionId: string;
  label: string;
  /** 当前方案下的默认键（每次重挂时现算，换方案能跟着变）。 */
  defaults: () => string[];
  run: () => void;
  precondition?: string;
  contextMenuGroupId?: string;
  contextMenuOrder?: number;
}

/**
 * 注册一个「键位可被设置页覆盖」的编辑器动作。
 *
 * Monaco 的 `addAction({keybindings})` 是一次性注册，改键只能 dispose 后重挂；
 * 而 `bindEditorCommand` 用的是「键码拼进 action id」的写法，重挂还会留下旧键。
 * 这里把「读覆盖 → 换算 → 重挂」收成一处，并在 `BINDINGS_EVENT` 时自动重挂，
 * 让设置页改完立刻生效，不用重开编辑器。
 *
 * 返回 remount：方案切换（Eclipse ↔ IDEA）时默认键会变，调用方要再挂一次。
 */
export function bindCustomizableEditorKey(editor: Editor, spec: CustomKeySpec): () => void {
  let action: monaco.IDisposable | null = null;
  const mount = () => {
    action?.dispose();
    const custom = getBindingOverride(spec.id);
    const keybindings = (custom ? [custom] : spec.defaults())
      .map(chordToMonacoKey)
      .filter((key): key is number => key !== null);
    action = editor.addAction({
      id: spec.actionId,
      label: spec.label,
      keybindings,
      precondition: spec.precondition,
      contextMenuGroupId: spec.contextMenuGroupId,
      contextMenuOrder: spec.contextMenuOrder,
      run: spec.run,
    });
  };
  mount();
  window.addEventListener(BINDINGS_EVENT, mount);
  editor.onDidDispose(() => {
    window.removeEventListener(BINDINGS_EVENT, mount);
    action?.dispose();
  });
  return mount;
}
