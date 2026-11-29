// Monaco 主题的护栏：`defineTheme({ colors })` 是**静默回落**——漏一个键不报错，
// 只会露出一块 VS Code 基色的灰。这份测试把「已经踩过的坑」钉成清单：
// 滚动条三档、gutter、浮层输入框，少一个就红。
import { expect, it } from "vitest";
import { buildThemeColors, type ThemePalette } from "./monacoTheme";

const PALETTE: ThemePalette = {
  bg: "#1c2531",
  float: "#2a3442",
  sunken: "#212b38",
  fg: "#e3e8ef",
  muted: "#a9b4c2",
  border: "#333c4a",
  borderSubtle: "#262f3b",
  primary: "#79c9c3",
  accent: "#2b3a41",
  selection: "#3a4f6b",
  selectionInk: "#ffffff",
  inactiveSelection: "#2a3a50",
  marker: "#4d8fe0",
  selectionHover: "#333a45",
  successInk: "#6cd39a",
  warningInk: "#e8b45c",
  destructiveInk: "#e88a8a",
};

/** 曾经显示成 VS Code 默认灰的键；顺序与「滚动条 → gutter → 浮层」对应。 */
const REQUIRED = [
  "scrollbarSlider.background",
  "scrollbarSlider.hoverBackground",
  "scrollbarSlider.activeBackground",
  "scrollbar.shadow",
  "editorGutter.background",
  "editorGutter.foldingControlForeground",
  "editorWidget.background",
  "editorWidget.foreground",
  "editorWidget.border",
  "widget.shadow",
  "editorSuggestWidget.background",
  "editorSuggestWidget.focusHighlightForeground",
  "editorHoverWidget.background",
  "input.background",
  "input.foreground",
  "input.placeholderForeground",
  "list.hoverBackground",
  "editorStickyScroll.border",
  "editorStickyScroll.shadow",
];

/** 基色里的中性灰/纯黑，出现在任何一处都说明该键没被本主题接管。 */
const BASE_NEUTRALS = [
  "#3c3c3c", "#2a2d2e", "#252526", "#454545", "#1e1e1e", "#2d2d30",
  "#79797966", "#646464b3", "#bfbfbf66", "#000000", "#dddddd",
];

const alphaOf = (value: string) => (value.length === 9 ? parseInt(value.slice(7), 16) : 255);

/** 相对亮度（0~255 归一），只用来比较两个色谁更亮。 */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

it("滚动条/gutter/浮层三组键必须全部显式给出，浅深两套覆盖一致", () => {
  const dark = buildThemeColors(PALETTE, "dark");
  const light = buildThemeColors(PALETTE, "light");
  expect(Object.keys(dark)).toEqual(expect.arrayContaining(REQUIRED));
  expect(Object.keys(light).sort()).toEqual(Object.keys(dark).sort());
});

it("颜色值只允许 #rrggbb 或 #rrggbbaa，且不许留基色中性灰", () => {
  for (const theme of ["dark", "light"] as const) {
    const colors = buildThemeColors(PALETTE, theme);
    for (const [key, value] of Object.entries(colors)) {
      expect(value, `${key}(${theme})`).toMatch(/^#[0-9a-f]{6}([0-9a-f]{2})?$/i);
      expect(BASE_NEUTRALS, `${key}(${theme}) 回落到基色 ${value}`).not.toContain(value.toLowerCase());
    }
  }
});

it("滑块三档亮度递增，且都用次要前景色派生（不是边框色）", () => {
  const colors = buildThemeColors(PALETTE, "dark");
  const idle = alphaOf(colors["scrollbarSlider.background"]);
  const hover = alphaOf(colors["scrollbarSlider.hoverBackground"]);
  const active = alphaOf(colors["scrollbarSlider.activeBackground"]);
  expect(idle).toBeLessThan(hover);
  expect(hover).toBeLessThan(active);
  // 边框色在深色下比编辑区只高 8pt，拿来当滑块等于看不见；必须走前景墨色。
  for (const key of ["scrollbarSlider.background", "scrollbarSlider.hoverBackground", "scrollbarSlider.activeBackground"]) {
    expect(colors[key].slice(0, 7)).toBe(PALETTE.muted);
  }
  expect(colors["scrollbar.shadow"]).toBe(PALETTE.bg);
});

it("浮层必须真的有分层机制：深色靠抬亮一级，浅色靠阴影，输入框再压一级", () => {
  const dark = buildThemeColors(PALETTE, "dark");
  const light = buildThemeColors(PALETTE, "light");
  for (const colors of [dark, light]) {
    expect(colors["editorWidget.background"]).toBe(PALETTE.float);
    expect(colors["editorSuggestWidget.background"]).toBe(PALETTE.float);
    expect(colors["editorHoverWidget.background"]).toBe(PALETTE.float);
    expect(colors["input.background"]).toBe(PALETTE.sunken);
    expect(colors["input.background"]).not.toBe(colors["editorWidget.background"]);
  }
  // 深色没有阴影可用，浮层只能靠明度抬升；浅色两个表面都是纯白，唯一的分层手段是阴影。
  // 两侧判据不同 —— 断言各自那一条，才不会被「两边恰好相等」蒙混过去。
  expect(luminance(dark["editorWidget.background"])).toBeGreaterThan(luminance(dark["editor.background"]));
  expect(alphaOf(dark["widget.shadow"])).toBeGreaterThan(0);
  expect(alphaOf(light["widget.shadow"])).toBeGreaterThan(0);
});
