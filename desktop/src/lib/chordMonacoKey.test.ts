import { describe, expect, it, vi } from "vitest";
import { KeyCode } from "monaco-editor/esm/vs/editor/common/standalone/standaloneEnums";

// 用 monaco 自己的 KeyCode 枚举替掉 monacoSetup：它是纯常量，node 环境能直接加载，
// 而 monacoSetup 会拖整个编辑器（jsdom 下还缺 document.queryCommandSupported）。
// 这样断言比对的是真实枚举值，键名拼错会得到 undefined ⇒ 返回 null ⇒ 测试红。
// KeyMod 在 standaloneEnums 里没有单独导出，这四个位是 monaco 的稳定常量。
const KeyMod = { CtrlCmd: 2048, Shift: 1024, Alt: 512 };
vi.mock("./monacoSetup", () => ({ monaco: { KeyCode, KeyMod } }));

const { chordToMonacoKey } = await import("./chordMonacoKey");

describe("chordToMonacoKey", () => {
  it("把设置页的绑定串换成 Monaco 位掩码", () => {
    expect(chordToMonacoKey("ctrl+shift+arrowup")).toBe(KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.UpArrow);
    expect(chordToMonacoKey("alt+shift+z")).toBe(KeyMod.Alt | KeyMod.Shift | KeyCode.KeyZ);
    expect(chordToMonacoKey("ctrl+alt+t")).toBe(KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.KeyT);
    expect(chordToMonacoKey("ctrl+/")).toBe(KeyMod.CtrlCmd | KeyCode.Slash);
    expect(chordToMonacoKey("ctrl+f5")).toBe(KeyMod.CtrlCmd | KeyCode.F5);
    expect(chordToMonacoKey("ctrl+space")).toBe(KeyMod.CtrlCmd | KeyCode.Space);
  });

  it("不认的键返回 null，调用方据此回落默认键", () => {
    expect(chordToMonacoKey("z")).toBeNull();
    expect(chordToMonacoKey("ctrl+nope")).toBeNull();
    expect(chordToMonacoKey("hyper+z")).toBeNull();
  });
});
