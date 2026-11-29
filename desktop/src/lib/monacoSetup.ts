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
import { javaTokenRules } from "./javaColors";
import { getStoredTheme, type Theme } from "./theme";
import { subscribeAppearance } from "./appearance";
import { buildThemeColors, readPalette } from "./monacoTheme";
import { getTableLookup } from "./tableLookup";
import { OPEN_TABLE_COMMAND, buildTableHover } from "./tableHover";
import { openTableInDb } from "./openTableFromHover";
import { subscribeFonts } from "./fonts";

self.MonacoEnvironment = {
  // 只有基础 worker（diff / 单词补全等），所有 label 共用。
  getWorker: () => new EditorWorker(),
};

const THEME_NAME = "nc-forge";
const strip = (hex: string) => hex.slice(1);

/**
 * 用壳子的真实 token 重建 Monaco 主题；切换浅/深色后需要再调一次。
 *
 * `rules`（语法高亮）留在这里，`colors`（界面配色）在 `monacoTheme` 里生成：
 * 前者要挂各语言的 token 规则，后者是一张「键缺了就回落 VS Code 基色」的表，
 * 拆出去才能单测覆盖率 —— 漏一个键不会报错，只会露出一块不属本主题的灰。
 */
export function applyMonacoTheme(theme: Theme): void {
  const palette = readPalette();
  monaco.editor.defineTheme(THEME_NAME, {
    base: theme === "dark" ? "vs-dark" : "vs",
    inherit: true,
    rules: [
      { token: "keyword", foreground: strip(palette.primary) },
      { token: "string", foreground: strip(palette.successInk) },
      { token: "comment", foreground: strip(palette.muted), fontStyle: "italic" },
      { token: "type", foreground: strip(palette.warningInk) },
      { token: "number", foreground: strip(palette.destructiveInk) },
      { token: "function", foreground: strip(palette.primary) },
      { token: "annotation", foreground: strip(palette.successInk) },
      ...javaTokenRules(theme),
      ...xmlThemeRules(theme),
      ...sqlThemeRules(),
    ],
    colors: buildThemeColors(palette, theme),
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
