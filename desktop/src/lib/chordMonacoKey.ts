import { monaco } from "./monacoSetup";

/**
 * 绑定串里的键名 → Monaco KeyCode。
 *
 * 逐项写 `monaco.KeyCode.X` 而不是用字符串查表：拼错枚举成员 tsc 会当场报错，
 * 而 `KeyCode["Arrowup"]` 这种动态索引会静默得到 undefined，最后表现成
 * 「设置里改了键，按下去没反应」。
 */
const CODES: Record<string, number> = {
  space: monaco.KeyCode.Space,
  enter: monaco.KeyCode.Enter,
  escape: monaco.KeyCode.Escape,
  tab: monaco.KeyCode.Tab,
  backspace: monaco.KeyCode.Backspace,
  delete: monaco.KeyCode.Delete,
  insert: monaco.KeyCode.Insert,
  home: monaco.KeyCode.Home,
  end: monaco.KeyCode.End,
  pageup: monaco.KeyCode.PageUp,
  pagedown: monaco.KeyCode.PageDown,
  arrowup: monaco.KeyCode.UpArrow,
  arrowdown: monaco.KeyCode.DownArrow,
  arrowleft: monaco.KeyCode.LeftArrow,
  arrowright: monaco.KeyCode.RightArrow,
  "/": monaco.KeyCode.Slash,
  ";": monaco.KeyCode.Semicolon,
  "'": monaco.KeyCode.Quote,
  ",": monaco.KeyCode.Comma,
  ".": monaco.KeyCode.Period,
  "[": monaco.KeyCode.BracketLeft,
  "]": monaco.KeyCode.BracketRight,
  "\\": monaco.KeyCode.Backslash,
  "-": monaco.KeyCode.Minus,
  "=": monaco.KeyCode.Equal,
  "`": monaco.KeyCode.Backquote,
};

/** 字母 / 数字 / F1–F12：这些只能动态索引，取不到时返回 null 让调用方回落默认键。 */
function dynamicCode(raw: string): number | undefined {
  const name = /^[a-z]$/.test(raw)
    ? `Key${raw.toUpperCase()}`
    : /^[0-9]$/.test(raw)
      ? `Digit${raw}`
      : /^f(?:[1-9]|1[0-9])$/.test(raw)
        ? raw.toUpperCase()
        : null;
  if (!name) return undefined;
  return (monaco.KeyCode as unknown as Record<string, number>)[name];
}

/**
 * 自定义键位串（`ctrl+shift+arrowup`）→ Monaco 的键位位掩码。
 *
 * 设置页存的是 `normalizeChord` 那套小写串，Monaco 要的是
 * `KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.UpArrow`。两头必须经过这里换算，
 * 否则「设置里改了但按下去没反应」——两者都不认识对方的格式。
 *
 * 不认的键返回 null（调用方据此回落到默认键）。
 */
export function chordToMonacoKey(chord: string): number | null {
  const parts = chord.toLowerCase().split("+");
  if (parts.length < 2) return null;
  const raw = parts.pop();
  if (!raw) return null;
  let mod = 0;
  for (const part of parts) {
    if (part === "ctrl") mod |= monaco.KeyMod.CtrlCmd;
    else if (part === "alt") mod |= monaco.KeyMod.Alt;
    else if (part === "shift") mod |= monaco.KeyMod.Shift;
    else return null;
  }
  const code = CODES[raw] ?? dynamicCode(raw);
  return typeof code === "number" ? mod | code : null;
}
