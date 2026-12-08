const DEFAULT_UI_FONT_FAMILY = '"Noto Sans SC", "Segoe UI", "Microsoft YaHei UI", sans-serif';
const DEFAULT_CODE_FONT_FAMILY = '"JetBrains Mono", "Noto Sans SC", Consolas, monospace';

// 🔴 与 index.css 的 `html[data-text-render="grayscale"]` 段**逐字一致**：CSS 换族时
// canvas 测量与 Monaco 必须跟着换，否则「测量用 Noto、显示用雅黑」会把结果表格的列宽
// 算错。为什么退化时换雅黑，见 `lib/textRender.ts` 的实测。
const GRAYSCALE_UI_FONT_FAMILY = '"Microsoft YaHei UI", "Microsoft YaHei", "Segoe UI", sans-serif';
const GRAYSCALE_CODE_FONT_FAMILY = '"JetBrains Mono", "Microsoft YaHei UI", Consolas, monospace';

let degraded = false;

/** 当前界面字体族。系统关掉字体平滑时是系统雅黑。 */
export function uiFontFamily(): string {
  return degraded ? GRAYSCALE_UI_FONT_FAMILY : DEFAULT_UI_FONT_FAMILY;
}

/** 当前代码/等宽字体族。中文回落同样跟着渲染能力走。 */
export function codeFontFamily(): string {
  return degraded ? GRAYSCALE_CODE_FONT_FAMILY : DEFAULT_CODE_FONT_FAMILY;
}

export function codeFontFamilyOf(custom: string): string {
  return custom.trim() ? `${custom.trim()}, ${codeFontFamily()}` : codeFontFamily();
}

let revision = 0;
let wired = false;
const listeners = new Set<() => void>();

/** 由 `applyTextRenderQuality` 在启动时调用（render 之前）。 */
export function setTextRenderDegraded(value: boolean): void {
  if (degraded === value) return;
  degraded = value;
  // 字体族变了，按旧字形量出来的宽度全部作废——复用「字体加载完成」那套失效机制。
  revision += 1;
  listeners.forEach(listener => listener());
}

/** Font swaps change cached glyph widths even when the requested CSS family has not changed. */
export function initializeFonts(): void {
  // Test/older hosts without FontFaceSet keep synchronous fallback metrics; no waiting is required.
  if (wired || typeof document === "undefined" || !document.fonts) return;
  wired = true;
  document.fonts.addEventListener("loadingdone", () => {
    revision += 1;
    listeners.forEach(listener => listener());
  });
}

export function getFontRevision(): number { return revision; }

export function subscribeFonts(listener: () => void): () => void {
  initializeFonts();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
