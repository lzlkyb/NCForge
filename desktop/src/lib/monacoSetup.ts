// Monaco 编辑器初始化：只引入编辑器核心 + NC 用得到的语言，不走 CDN，不带 TS/JSON/CSS 的语言服务 worker。
// 语言智能（补全/跳转/诊断）由之后 M4 的 jdt.ls 提供，这里只负责显示与编辑。
import * as monaco from "monaco-editor/esm/vs/editor/editor.api";
import "./monacoContributions";
import "monaco-editor/esm/vs/basic-languages/java/java.contribution";
import "monaco-editor/esm/vs/basic-languages/xml/xml.contribution";
import { registerSqlLanguages, sqlThemeRules } from "./monacoSql";
import "monaco-editor/esm/vs/basic-languages/javascript/javascript.contribution";
import "monaco-editor/esm/vs/basic-languages/typescript/typescript.contribution";
import "monaco-editor/esm/vs/basic-languages/html/html.contribution";
import "monaco-editor/esm/vs/basic-languages/css/css.contribution";
import "monaco-editor/esm/vs/basic-languages/ini/ini.contribution";
import "monaco-editor/esm/vs/basic-languages/markdown/markdown.contribution";
import { registerJsonLanguage } from "./monacoJson";
import { registerNcXml, xmlThemeRules } from "./monacoNcXml";
import { wireFixedContextViewGuard } from "./monacoContextViewGuard";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import { javaPalette, javaTokenRules } from "./javaColors";
import { getStoredTheme, type Theme } from "./theme";
import { subscribeAppearance } from "./appearance";
import { getTableLookup } from "./tableLookup";
import { OPEN_TABLE_COMMAND, buildTableHover } from "./tableHover";
import { openTableInDb } from "./openTableFromHover";
import { subscribeFonts } from "./fonts";

self.MonacoEnvironment = {
  // 只有基础 worker（diff / 单词补全等），所有 label 共用。
  getWorker: () => new EditorWorker(),
};

/** 读一个 `--xxx: H S% L%` 形式的 CSS 变量，转成 `#rrggbb`（Monaco 主题只认十六进制）。 */
function tokenHex(name: string): string {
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

const THEME_NAME = "nc-forge";

/** 用壳子的真实 token 重建 Monaco 主题；切换浅/深色后需要再调一次。 */
export function applyMonacoTheme(theme: Theme): void {
  const bg = tokenHex("--card");
  const fg = tokenHex("--foreground");
  const muted = tokenHex("--muted-foreground");
  const border = tokenHex("--border");
  const primary = tokenHex("--primary");
  const accent = tokenHex("--accent");
  const selection = tokenHex("--selection-bg");
  const selectionInk = tokenHex("--selection-fg");
  const inactiveSelection = tokenHex("--selection-inactive");
  const marker = tokenHex("--selection-marker");
  // Translucent matches keep token colors and diagnostic decorations legible.
  const occurrence = marker + (theme === "dark" ? "1C" : "20");
  const match = marker + (theme === "dark" ? "24" : "2A");
  const diffLineOpacity = "0D";
  const diffTextOpacity = "16";
  const strip = (hex: string) => hex.slice(1);
  monaco.editor.defineTheme(THEME_NAME, {
    base: theme === "dark" ? "vs-dark" : "vs",
    inherit: true,
    rules: [
      { token: "keyword", foreground: strip(primary) },
      { token: "string", foreground: strip(tokenHex("--success-ink")) },
      { token: "comment", foreground: strip(muted), fontStyle: "italic" },
      { token: "type", foreground: strip(tokenHex("--warning-ink")) },
      { token: "number", foreground: strip(tokenHex("--destructive-ink")) },
      { token: "function", foreground: strip(primary) },
      { token: "annotation", foreground: strip(tokenHex("--success-ink")) },
      ...javaTokenRules(theme),
      ...xmlThemeRules(theme),
      ...sqlThemeRules(),
    ],
    colors: {
      "focusBorder": marker,
      "inputOption.activeBorder": marker,
      "inputOption.activeBackground": selection,
      "inputOption.activeForeground": selectionInk,
      "list.activeSelectionBackground": selection,
      "list.activeSelectionForeground": selectionInk,
      "list.inactiveSelectionBackground": inactiveSelection,
      "list.focusOutline": marker,
      "editor.background": bg,
      "editor.foreground": fg,
      "editorLineNumber.foreground": muted,
      "editorLineNumber.activeForeground": fg,
      "editor.lineHighlightBackground": tokenHex("--selection-hover") + "99",
      "editor.selectionBackground": selection,
      "editor.inactiveSelectionBackground": inactiveSelection,
      "editor.selectionHighlightBackground": occurrence,
      "editor.wordHighlightBackground": occurrence,
      "editor.wordHighlightTextBackground": occurrence,
      "editor.wordHighlightStrongBackground": match,
      "editor.findMatchHighlightBackground": occurrence,
      "editor.findMatchBackground": match,
      "editor.findMatchBorder": marker,
      "editor.rangeHighlightBackground": marker + (theme === "dark" ? "1F" : "16"),
      "diffEditor.insertedLineBackground": tokenHex("--success-ink") + diffLineOpacity,
      "diffEditor.removedLineBackground": tokenHex("--destructive-ink") + diffLineOpacity,
      "diffEditor.insertedTextBackground": tokenHex("--success-ink") + diffTextOpacity,
      "diffEditor.removedTextBackground": tokenHex("--destructive-ink") + diffTextOpacity,
      "editorOverviewRuler.findMatchForeground": marker + "80",
      "editorOverviewRuler.selectionHighlightForeground": marker + "60",
      "minimap.findMatchHighlight": marker,
      "minimap.selectionOccurrenceHighlight": marker + "A0",
      "editorCursor.foreground": primary,
      // 执行行痕的 overview ruler 标记色：canvas 不解析 CSS var，必须走主题色键（随浅/深重建）。
      "ncforge.runTrace": primary,
      "editorIndentGuide.background1": border,
      "editorIndentGuide.activeBackground1": primary + "80",
      "editorBracketMatch.background": occurrence,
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
      "editorError.foreground": tokenHex("--destructive-ink"),
      "editorWarning.foreground": tokenHex("--warning-ink"),
      "editorInfo.foreground": `#${javaPalette(theme).namespace}`,
      "editorWidget.background": bg,
      "editorWidget.border": border,
      "editorSuggestWidget.background": bg,
      "editorSuggestWidget.border": border,
      "editorSuggestWidget.foreground": fg,
      "editorSuggestWidget.selectedBackground": selection,
      "editorSuggestWidget.selectedForeground": selectionInk,
      "editorSuggestWidget.highlightForeground": primary,
      "editorHoverWidget.background": bg,
      "editorHoverWidget.foreground": fg,
      "editorHoverWidget.border": border,
      "editorHoverWidget.statusBarBackground": accent,
      "editorWidget.foreground": fg,
      "editorMarkerNavigation.background": bg,
      "peekViewEditor.background": bg,
      "peekViewEditorGutter.background": bg,
      "peekViewResult.background": bg,
      "peekViewResult.lineForeground": fg,
      "peekViewResult.fileForeground": fg,
      "peekViewResult.selectionBackground": selection,
      "peekViewResult.selectionForeground": selectionInk,
      "peekViewTitle.background": bg,
      "peekViewTitleLabel.foreground": fg,
      "peekViewTitleDescription.foreground": muted,
      "peekView.border": border,
      "scrollbarSlider.background": border + "99",
    },
  });
  monaco.editor.setTheme(THEME_NAME);
}

let themeWired = false;
let hoverWired = false;
let cmdWired = false;

/**
 * 悬停卡片里那个「在数据库中打开」链接的信任白名单。
 *
 * **不要写成 `isTrusted: true`**：那等于允许卡片里的任意 `command:` 链接执行任意
 * 命令（内容一旦被拼脏就是一条提权路径）。给数组时 Monaco 只放行列出的命令
 * （`markdownRenderer.js` 的 `toAllowCommandsOption`）。
 */
const HOVER_TRUSTED = { enabledCommands: [OPEN_TABLE_COMMAND] };

/**
 * 注册「在数据库中打开」命令。
 *
 * 坑：`run` 的签名是 `(accessor, ...args)`，**第一个参数是服务访问器**，命令参数
 * 从第二个开始。写成 `run: (table) => …` 会拿到一个对象，表现就是"点了没反应"。
 */
function wireTableCommand(): void {
  if (cmdWired) return;
  cmdWired = true;
  monaco.editor.addCommand({
    id: OPEN_TABLE_COMMAND,
    run: (_accessor, table?: unknown) => {
      if (typeof table === "string" && table) void openTableInDb(table);
    },
  });
}

/**
 * 在 Java 文件里悬停表名，显示这张表的字段。
 *
 * 几点取舍：
 * - 只在**字符串字面量里**生效：`String pam_equip` 这种 Java 标识符不该弹表结构。
 * - 只认「词本身是表名」：`e.pk_used_status` 里的别名 `e` 全工作区可能指一百张表，
 *   解析它需要整段 SQL 的上下文，这里不做（会误报）。
 * - 内容用 Markdown 表格：Monaco 的浮层只吃得下 Markdown/文本，做不出自定义卡片。
 *   内容怎么拼由 `tableHover.buildTableHover` 负责（可单测），这里只做适配。
 */
function wireTableHover(): void {
  if (hoverWired) return;
  hoverWired = true;
  monaco.languages.registerHoverProvider("java", {
    provideHover: async (model, position) => {
      const lookup = getTableLookup();
      if (!lookup) return null;
      const line = model.getLineContent(position.lineNumber);
      const hit = await buildTableHover(line, position.column, lookup);
      if (!hit) return null;
      return {
        range: new monaco.Range(
          position.lineNumber,
          hit.start + 1,
          position.lineNumber,
          Math.max(hit.end, hit.start + 1),
        ),
        // isTrusted 只放行我们自己的命令：卡片正文是拼出来的 Markdown，
        // 给 true 就等于让里面任何 `command:` 链接都能执行
        contents: [{ value: hit.markdown, isTrusted: HOVER_TRUSTED }],
      };
    },
  });
}

/** 首次使用前调用：建主题并跟随壳子的 `themechange` 事件。幂等。 */
export function initMonaco(): typeof monaco {
  registerSqlLanguages(monaco);
  registerJsonLanguage(monaco);
  registerNcXml(monaco);
  wireFixedContextViewGuard(monaco);
  if (!themeWired) {
    themeWired = true;
    subscribeFonts(() => monaco.editor.remeasureFonts());
    applyMonacoTheme(getStoredTheme());
    // 事件在 applyTheme 里的 class 切换之后发出，此时 getComputedStyle 读到的已是新主题的变量。
    window.addEventListener("themechange", (e) => applyMonacoTheme((e as CustomEvent<Theme>).detail));
    subscribeAppearance(() => applyMonacoTheme(document.documentElement.classList.contains("dark") ? "dark" : "light"));
  }
  wireTableHover();
  wireTableCommand();
  return monaco;
}

export { monaco };
