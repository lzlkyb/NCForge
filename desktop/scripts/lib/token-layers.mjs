/**
 * 令牌分层检查（P0-2）。
 *
 * 唯一会真正让主题"瞎掉"的错法：新增语义色只写了 :root、忘了 .dark（或反之）。
 * 这里只查这一条——它是可判定的；至于"页面别直接引用 primitive"这种风格问题，
 * 存量太大且收益低，不做硬门禁（见 DESIGN.md §2 的约定）。
 */

import { list } from "postcss";

/** 不属于「语义色」的令牌前缀：原语（刻度）、组件层（允许单边定义）。 */
const NON_SEMANTIC = [
  "--r-",
  "--row-h",
  "--w-modal-",
  "--h-",
  "--gap-",
  "--dur",
  "--ease",
  "--dur-",
  "--ease-",
  "--fs-",
  "--lh-",
  "--sh-",
  "--grad-",
  "--shadow-",
  "--glass-",
  "--chart-",
  "--badge-",
  "--material-",
  "--forge-",
  "--window-",
  "--version-",
  "--logo-",
  "--card-primary-",
  "--radius",
  "--disabled-opacity",
  "--border-strong",
  "--hero-",
  "--header-",
  "--raised",
];

export function stripCssComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
}

/** 顶层块（depth 0 → 1 → 0）。按选择器原文取第一个匹配块。 */
export function topLevelBlocks(rawText) {
  const lines = stripCssComments(rawText).split("\n");
  const blocks = [];
  let depth = 0;
  let current = null;
  lines.forEach((line, i) => {
    if (depth === 0 && line.includes("{")) {
      current = { selector: line.slice(0, line.indexOf("{")).trim(), start: i + 1, decls: [] };
    }
    if (current && depth >= 1) {
      const m = line.match(/^\s*(--[\w-]+)\s*:\s*([^;]+);/);
      if (m) current.decls.push({ token: m[1], value: m[2].trim(), line: i + 1 });
    }
    for (const ch of line) {
      if (ch === "{") depth += 1;
      else if (ch === "}") depth -= 1;
    }
    if (current && depth === 0) {
      blocks.push(current);
      current = null;
    }
  });
  return blocks;
}

export function isSemantic(token) {
  return !NON_SEMANTIC.some((p) => token === p || (p.endsWith("-") && token.startsWith(p)));
}

/** 值是 var(...) 引用时自动跟随被引令牌，不需要在另一主题再写一份（如 --ring: var(--primary)）。 */
export function isReference(value) {
  return /^var\(/.test(String(value).trim());
}

/** 同名顶层块可能不止一个（index.css 有 3 个 :root：动效 / 色彩 / 几何档位），必须合并。 */
export function mergeBySelector(blocks, selector) {
  // 预览与正式界面共享调色板；只拆顶层逗号，不能把 :is() 的分支当根选择器。
  return blocks.filter((b) => list.comma(b.selector).includes(selector)).flatMap((b) => b.decls);
}

/**
 * @returns {{ missingInDark: {token:string,line:number}[], missingInLight: {token:string,line:number}[] }}
 */
export function checkThemePairs(rawText) {
  const blocks = topLevelBlocks(rawText);
  const light = mergeBySelector(blocks, ":root");
  const dark = mergeBySelector(blocks, ".dark");
  if (!light.length || !dark.length) return { missingInDark: [], missingInLight: [] };

  const darkTokens = new Set(dark.map((d) => d.token));
  const lightTokens = new Set(light.map((d) => d.token));

  const missingInDark = light
    .filter((d) => isSemantic(d.token) && !isReference(d.value) && !darkTokens.has(d.token))
    .map((d) => ({ token: d.token, line: d.line }));
  const missingInLight = dark
    .filter((d) => isSemantic(d.token) && !isReference(d.value) && !lightTokens.has(d.token))
    .map((d) => ({ token: d.token, line: d.line }));

  return { missingInDark, missingInLight };
}

/**
 * 图标语义色检查（DESIGN.md R4.1，2026-11-28）。
 *
 * 查两条，都是「今天没错、明天会错」的回归口子：
 *
 * 1. **`--icon-*` 不得用 `color-mix(... var(--foreground) ...)` 派生。**
 *    这是「图标太素」的原始病因：改造前 `--wb-icon-blue` 写成
 *    `color-mix(in srgb, hsl(var(--foreground)) 55%, 色相)`，55% 前景墨色把色相压成灰，
 *    而且深色主题下前景是亮字，两边都洗色。光把值改对不够——不钉死写法，
 *    下一次「顺手统一一下」就会把它改回去，且没有任何测试会红。
 *
 * 2. **`<Icon tone="…">` 不许写字面量。**
 *    色相必须来自 `src/lib/iconTone.ts` 的映射（唯一真源）。字面量一多，
 *    「表格是绿」这种约定就会散落到各处，改一次色相要 grep 全仓。
 *
 * @param {{path:string,text:string}[]} files
 * @returns {{path:string,line:number,reason:string}[]}
 */
export function checkIconTone(files) {
  const out = [];
  const ICON_TOKEN = /^\s*(--icon-[\w-]+|--wb-icon-[\w-]+)\s*:\s*([^;]+);/;
  const LITERAL_TONE = /<Icon\b[^>]*?\btone="[^"]*"/g;

  for (const file of files) {
    const lines = stripCssComments(file.text).split("\n");
    lines.forEach((line, i) => {
      const m = ICON_TOKEN.exec(line);
      if (m && /color-mix\s*\(/.test(m[2])) {
        out.push({
          path: file.path,
          line: i + 1,
          reason: `${m[1]} 用 color-mix 派生 —— 前景色会把色相洗成灰，请直接引用 --icon-* 字面值`,
        });
      }
    });

    if (!file.path.endsWith(".tsx") || /components\/ui\/icon\.tsx$/.test(file.path)) continue;
    const body = stripTsComments(file.text);
    for (const hit of body.matchAll(LITERAL_TONE)) {
      out.push({
        path: file.path,
        line: body.slice(0, hit.index).split("\n").length,
        reason: `${hit[0]} —— 图标色相必须取自 lib/iconTone.ts，不要在调用点写字面量`,
      });
    }
  }
  return out;
}

/** 去掉注释但不改行数（行号要对得上源文件）。 */
function stripTsComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, (m) => " ".repeat(m.length));
}

/**
 * 表面与边框检查（DESIGN.md R4.2，2026-11-29）。
 *
 * 两条禁令都是「今天对了、明天会错」的口子：
 *
 * 1. `--border*` 必须是裸 HSL 三角组。全仓有 20 处 `hsl(var(--border) / n)` 二次叠加，
 *    一旦某个主题把 `--border` 写成 rgba，那些地方会生成非法颜色而**静默失效**
 *    （浏览器整条声明丢弃，边框直接消失），且不会有任何测试变红。
 * 2. 不许 `color-mix(card N%, border)` 派生表面/分隔线。浅色下 card 比 border 亮、
 *    深色下 card 比 border 暗，同一个 mix 在两侧得到**相反的明暗方向** ——
 *    `--dbx-grid-rule` 在深色下正是这样退化成 `= border`，让表格溶成网格纸。
 *
 * @param {{path:string,text:string}[]} files
 * @returns {{path:string,line:number,reason:string}[]}
 */
export function checkSurfaces(files) {
  const out = [];
  const BORDER = /^\s*(--border|--border-subtle|--border-strong)\s*:\s*([^;]+);/;
  const HSL_TRIPLE = /^[\d.]+\s+[\d.]+%\s+[\d.]+%$/;
  const VAR_REF = /^var\(--[\w-]+\)$/;

  for (const file of files) {
    const lines = stripCssComments(file.text).split("\n");
    lines.forEach((line, i) => {
      const m = BORDER.exec(line);
      if (m) {
        const v = m[2].trim();
        if (!HSL_TRIPLE.test(v) && !VAR_REF.test(v)) {
          out.push({
            path: file.path,
            line: i + 1,
            reason: `${m[1]} 必须是裸 HSL 三角组（如 \`215 15% 23%\`）或 var() 转发，实际是 \`${v}\` —— 全仓 20 处 hsl(var(--border) / n) 二次叠加会静默失效`,
          });
        }
      }
      if (
        /color-mix\s*\(\s*in\s+[a-z-]+/.test(line) &&
        /var\(--color-card\)/.test(line) &&
        /var\(--color-border\)/.test(line)
      ) {
        out.push({
          path: file.path,
          line: i + 1,
          reason:
            "color-mix(card, border) 派生表面/分隔线 —— 明暗两侧方向相反，深色会退化成与 border 等重（表格溶成网格纸）",
        });
      }
    });
  }
  return out;
}
