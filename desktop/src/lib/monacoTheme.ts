// Monaco 主题的**配色表**：把 CSS 令牌翻成 Monaco 认的十六进制，一处生成 `colors`。
//
// 为什么要单独一个文件：`defineTheme` 的 `colors` 是「键缺失就静默回落 VS Code 基色」——
// 漏一个键不会报错，只会露出一块不属本主题的灰（滚动条滑块、查找框、折叠三角都是这么来的）。
// 混在 `monacoSetup` 里既读不出覆盖率，也没法测；拆成纯函数后 `monacoTheme.test.ts`
// 能把「这三组键必须存在、且不许等于 VS Code 默认灰」钉死。
//
// 纪律：本文件的色**只能**来自调色板参数或主题分支，不许写裸色值
// （例外只有阴影：Monaco 的 `widget.shadow` 只吃颜色，本站阴影在两侧都是纯黑，
//  见 `SHADOW_ALPHA`）。
import { javaPalette } from "./javaColors";
import type { Theme } from "./theme";

/** 从 CSS 令牌解析出来的一组十六进制（`#rrggbb`），由 `readPalette` 填充。 */
export type ThemePalette = {
  bg: string;            // --card          编辑器本体（表面 2）
  float: string;         // --popover       浮层（表面 4）：查找框、补全、悬停卡
  sunken: string;        // --muted         轻压（表面 3）：浮层里的输入框
  fg: string;            // --foreground
  muted: string;         // --muted-foreground
  border: string;        // --border
  borderSubtle: string;  // --border-subtle
  primary: string;       // --primary
  accent: string;        // --accent
  selection: string;     // --selection-bg
  selectionInk: string;  // --selection-fg
  inactiveSelection: string; // --selection-inactive
  marker: string;        // --selection-marker
  selectionHover: string;// --selection-hover
  successInk: string;    // --success-ink
  warningInk: string;    // --warning-ink
  destructiveInk: string;// --destructive-ink
};

/** 令牌名 → 调色板字段，`readPalette` 照表读，避免手抄漏项。 */
const PALETTE_SOURCE: Record<keyof ThemePalette, string> = {
  bg: "--card",
  float: "--popover",
  sunken: "--muted",
  fg: "--foreground",
  muted: "--muted-foreground",
  border: "--border",
  borderSubtle: "--border-subtle",
  primary: "--primary",
  accent: "--accent",
  selection: "--selection-bg",
  selectionInk: "--selection-fg",
  inactiveSelection: "--selection-inactive",
  marker: "--selection-marker",
  selectionHover: "--selection-hover",
  successInk: "--success-ink",
  warningInk: "--warning-ink",
  destructiveInk: "--destructive-ink",
};

/** 读一个 `--xxx: H S% L%` 形式的 CSS 变量，转成 `#rrggbb`（Monaco 主题只认十六进制）。 */
export function tokenHex(name: string): string {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const m = raw.match(/^([\d.]+)\s+([\d.]+)%\s+([\d.]+)%/);
  if (!m) return "#808080";
  const h = Number(m[1]);
  const s = Number(m[2]) / 100;
  const l = Number(m[3]) / 100;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(255 * c).toString(16).padStart(2, "0");
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

/** 调色板快照。切换浅/深色后壳子的变量已换，调用方负责重新读一次。 */
export function readPalette(): ThemePalette {
  const entries = Object.entries(PALETTE_SOURCE) as [keyof ThemePalette, string][];
  return Object.fromEntries(entries.map(([key, token]) => [key, tokenHex(token)])) as ThemePalette;
}

/** 滚动条滑块三档透明度：与全局 `::-webkit-scrollbar-thumb`（0.25 / 0.45）同一刻度。
 * 编辑器里的滚动条和面板上的滚动条必须长得一模一样，否则一眼看出是两套控件。
 */
const SCROLL_ALPHA = { idle: "40", hover: "73", active: "99" };

/** 纯黑阴影的两档透明度（浅色 10%、深色 30%）；本站两条主题的 `--sh-pop` 都是纯黑。 */
const SHADOW_ALPHA = { light: "1A", dark: "4D" };

/** 行悬停叠加不透明度：浅色压暗 4%、深色提亮 8%——靠「加墨」而不是靠换表面。 */
const LIST_HOVER_ALPHA = { light: "0A", dark: "14" };

/** 校验用/诊断用的淡底不透明度（与全站「本色 12% 淡底」同一口径）。 */
const TINT_ALPHA = "1F";

/**
 * 生成 `defineTheme({ colors })` 的完整映射。
 *
 * 纯函数：同 `palette` + `theme` 必得同一份表，所以可以在 node 里跑测试。
 * `base` 仍是 `vs` / `vs-dark`（`inherit: true`），这里补的就是基色里那些
 * 「不写就露出 VS Code 灰」的键：滚动条滑块、浮层输入框、列表悬停、gutter 折叠三角。
 */
export function buildThemeColors(palette: ThemePalette, theme: Theme): Record<string, string> {
  const { bg, fg, muted, border, borderSubtle, float, sunken, primary, accent, selection } = palette;
  const { selectionInk, inactiveSelection, marker, selectionHover } = palette;
  const dark = theme === "dark";
  const scroll = (a: string) => muted + a;
  const tint = (hex: string) => hex + TINT_ALPHA;

  return {
    focusBorder: marker,
    "inputOption.activeBorder": marker,
    "inputOption.activeBackground": selection,
    "inputOption.activeForeground": selectionInk,
    "list.activeSelectionBackground": selection,
    "list.activeSelectionForeground": selectionInk,
    "list.inactiveSelectionBackground": inactiveSelection,
    "list.focusOutline": marker,
    // 列表/补全行的鼠标悬停：基色是 `#2A2D2E` 中性灰，在深空蓝底上是一块「脏」斑。
    "list.hoverBackground": fg + (dark ? LIST_HOVER_ALPHA.dark : LIST_HOVER_ALPHA.light),
    "editor.background": bg,
    "editor.foreground": fg,
    "editorLineNumber.foreground": muted,
    "editorLineNumber.activeForeground": fg,
    "editor.lineHighlightBackground": selectionHover + "99",
    "editor.selectionBackground": selection,
    "editor.inactiveSelectionBackground": inactiveSelection,
    "editor.selectionHighlightBackground": marker + (dark ? "1C" : "20"),
    "editor.wordHighlightBackground": marker + (dark ? "1C" : "20"),
    "editor.wordHighlightTextBackground": marker + (dark ? "1C" : "20"),
    "editor.wordHighlightStrongBackground": marker + (dark ? "24" : "2A"),
    "editor.findMatchHighlightBackground": marker + (dark ? "1C" : "20"),
    "editor.findMatchBackground": marker + (dark ? "24" : "2A"),
    "editor.findMatchBorder": marker,
    "editor.rangeHighlightBackground": marker + (dark ? "1F" : "16"),
    "diffEditor.insertedLineBackground": palette.successInk + "0D",
    "diffEditor.removedLineBackground": palette.destructiveInk + "0D",
    "diffEditor.insertedTextBackground": palette.successInk + "16",
    "diffEditor.removedTextBackground": palette.destructiveInk + "16",
    "editorOverviewRuler.findMatchForeground": marker + "80",
    "editorOverviewRuler.selectionHighlightForeground": marker + "60",
    "minimap.findMatchHighlight": marker,
    "minimap.selectionOccurrenceHighlight": marker + "A0",
    "editorCursor.foreground": primary,
    // 执行行痕的 overview ruler 标记色：canvas 不解析 CSS var，必须走主题色键（随浅/深重建）。
    "ncforge.runTrace": primary,
    "editorIndentGuide.background1": border,
    "editorIndentGuide.activeBackground1": primary + "80",
    "editorBracketMatch.background": marker + (dark ? "1C" : "20"),
    "editorBracketMatch.border": primary,
    // 括号六档：从 `javaColors` 的 bracket 数组取，六色互不相同才能看出嵌套层级。
    // 引线用同色低透明度：实色引线在密集代码里会把版面切碎。
    ...Object.fromEntries(javaPalette(theme).bracket.flatMap((hex, i) => [
      [`editorBracketHighlight.foreground${i + 1}`, `#${hex}`],
      [`editorBracketPairGuide.background${i + 1}`, `#${hex}33`],
      [`editorBracketPairGuide.activeBackground${i + 1}`, `#${hex}80`],
    ])),
    // 诊断色必须与行尾 Error Lens 同源（`src/error-lens.css` 用的是 --*-ink）：
    // 不覆盖的话波浪线走 Monaco 基色（深色 #f14c4c），同一个错误会显示成两个红。
    "editorError.foreground": palette.destructiveInk,
    "editorWarning.foreground": palette.warningInk,
    "editorInfo.foreground": `#${javaPalette(theme).namespace}`,

    // ── gutter ───────────────────────────────────────────────────────────────
    // 基色里 gutter 背景取自 `editor.background`，但显式写死一次，免得将来基色改动时
    // 行号区跟编辑区差半个色阶（差一点就是一竖条「脏边」）。
    "editorGutter.background": bg,
    // 折叠三角默认取 `iconForeground`（中性 #c5c5c5），比正文还亮，喧宾夺主。
    "editorGutter.foldingControlForeground": muted,

    // ── 浮层（查找框 / 补全 / 悬停卡）────────────────────────────────────────
    // 浮层一律抬到表面 4、并压一层阴影：基色里它们和编辑区同色，只靠一条边框，
    // 深色下等于「白边里糊着一样的底」，看不出是浮在代码上面。
    "editorWidget.background": float,
    "editorWidget.foreground": fg,
    "editorWidget.border": border,
    "widget.shadow": "#000000" + (dark ? SHADOW_ALPHA.dark : SHADOW_ALPHA.light),
    "editorSuggestWidget.background": float,
    "editorSuggestWidget.border": border,
    "editorSuggestWidget.foreground": fg,
    "editorSuggestWidget.selectedBackground": selection,
    "editorSuggestWidget.selectedForeground": selectionInk,
    "editorSuggestWidget.highlightForeground": primary,
    // 命中片段在选中行里的强调色：默认是 #2AAAFF，跟本主题的青色对不上。
    "editorSuggestWidget.focusHighlightForeground": primary,
    "editorHoverWidget.background": float,
    "editorHoverWidget.foreground": fg,
    "editorHoverWidget.border": border,
    "editorHoverWidget.statusBarBackground": accent,
    // 浮层里的输入框（查找/替换、重命名、补全筛选）：基色深色是 #3C3C3C 纯灰方块。
    // 用「轻压」表面：浅色下比卡白略沉、深色下比浮层略暗，两个方向都是「凹进去的槽」。
    "input.background": sunken,
    "input.foreground": fg,
    "input.placeholderForeground": muted,
    "inputValidation.errorBorder": palette.destructiveInk,
    "inputValidation.errorBackground": tint(palette.destructiveInk),
    "inputValidation.warningBorder": palette.warningInk,
    "inputValidation.warningBackground": tint(palette.warningInk),
    "inputValidation.infoBorder": primary,
    "inputValidation.infoBackground": tint(primary),
    "editorMarkerNavigation.background": float,
    "peekViewEditor.background": bg,
    "peekViewEditorGutter.background": bg,
    "peekViewResult.background": sunken,
    "peekViewResult.lineForeground": fg,
    "peekViewResult.fileForeground": fg,
    "peekViewResult.selectionBackground": selection,
    "peekViewResult.selectionForeground": selectionInk,
    "peekViewTitle.background": sunken,
    "peekViewTitleLabel.foreground": fg,
    "peekViewTitleDescription.foreground": muted,
    "peekView.border": border,

    // ── 滚动条 ───────────────────────────────────────────────────────────────
    // 三档都必须写：只写 `background` 的话，一悬停/一拖动就回落到基色的
    // #646464 / #BFBFBF 中性灰——「静止时看不见，一动就变灰」正是它。
    "scrollbarSlider.background": scroll(SCROLL_ALPHA.idle),
    "scrollbarSlider.hoverBackground": scroll(SCROLL_ALPHA.hover),
    "scrollbarSlider.activeBackground": scroll(SCROLL_ALPHA.active),
    // 滚动时贴边那条阴影：基色深色是纯 #000000 实线，等于凭空多一条黑缝。
    "scrollbar.shadow": bg,

    // ── 粘性滚动（native sticky scroll）─────────────────────────────────────
    "editorStickyScroll.background": bg,
    // 基色无边框 ⇒ 粘性块与正文之间没有分隔；阴影又是 #000000，深色下像一道黑杠。
    "editorStickyScroll.border": borderSubtle,
    "editorStickyScroll.shadow": bg,
  };
}
