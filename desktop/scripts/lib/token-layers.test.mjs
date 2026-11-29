import { test } from "node:test";
import assert from "node:assert/strict";
import { checkThemePairs, checkIconTone, checkSurfaces, isReference, isSemantic, topLevelBlocks } from "./token-layers.mjs";

const css = (light, dark) => `:root {\n${light}\n}\n.dark {\n${dark}\n}\n`;

test("明暗成对定义 → 无缺失", () => {
  const r = checkThemePairs(css("  --background: 0 0% 100%;", "  --background: 0 0% 10%;"));
  assert.deepEqual(r, { missingInDark: [], missingInLight: [] });
});

test("只在浅色写字面色 → missingInDark", () => {
  const r = checkThemePairs(
    css("  --brand: 200 50% 40%;\n  --background: 0 0% 100%;", "  --background: 0 0% 10%;"),
  );
  assert.deepEqual(r.missingInDark.map((x) => x.token), ["--brand"]);
  assert.deepEqual(r.missingInLight, []);
});

test("只在深色写字面色 → missingInLight", () => {
  const r = checkThemePairs(css("  --background: 0 0% 100%;", "  --brand-strong: 0 0% 0%;"));
  assert.deepEqual(r.missingInLight.map((x) => x.token), ["--brand-strong"]);
});

test("var 引用型令牌自动跟随主题，不要求成对（--ring: var(--primary)）", () => {
  const r = checkThemePairs(css("  --ring: var(--primary);", "  --primary: 170 50% 40%;"));
  assert.deepEqual(r.missingInDark, []);
  assert.equal(isReference("var(--primary)"), true);
  assert.equal(isReference(" 0 0% 100%"), false);
});

test("primitive 与组件层令牌不参与配对检查", () => {
  for (const t of ["--r-control", "--dur-fast", "--ease", "--sh-card", "--chart-1", "--material-shell", "--forge-edge"]) {
    assert.equal(isSemantic(t), false, t);
  }
  for (const t of ["--background", "--primary-foreground", "--success-ink", "--border"]) {
    assert.equal(isSemantic(t), true, t);
  }
});

test("多个 :root 块合并后再比对（index.css 有动效/色彩/几何三个 :root）", () => {
  const text = [
    ":root { --dur-fast: 100ms; }",
    ":root { --background: 0 0% 100%; }",
    ":root { --r-control: 8px; }",
    ".dark { --background: 0 0% 10%; }",
    "",
  ].join("\n");
  const r = checkThemePairs(text);
  assert.deepEqual(r.missingInDark, []);
  assert.ok(topLevelBlocks(text).filter((b) => b.selector === ":root").length === 3);
});

// —— 图标语义色（DESIGN.md R4.1） ——
test("图标色用 color-mix 派生 → 报错（这是「太素」的原始病因）", () => {
  const r = checkIconTone([
    { path: "src/workspace.css", text: ":root {\n  --wb-icon-blue: color-mix(in srgb, hsl(var(--foreground)) 55%, hsl(216 58% 42%));\n}\n" },
  ]);
  assert.equal(r.length, 1);
  assert.equal(r[0].line, 2);
  assert.match(r[0].reason, /color-mix/);
});

test("图标色引用 --icon-* 字面值 → 通过", () => {
  const r = checkIconTone([
    { path: "src/workspace.css", text: ":root {\n  --wb-icon-blue: hsl(var(--icon-blue));\n}\n" },
    { path: "src/index.css", text: ":root {\n  --icon-blue: 214 84% 44%;\n}\n" },
  ]);
  assert.deepEqual(r, []);
});

test("<Icon tone=\"green\"> 字面量 → 报错；tone={变量} 通过", () => {
  const bad = checkIconTone([{ path: "src/a.tsx", text: 'const A = () => <Icon name="table" tone="green" />;\n' }]);
  assert.equal(bad.length, 1);
  assert.match(bad[0].reason, /iconTone\.ts/);

  const ok = checkIconTone([{ path: "src/b.tsx", text: "const B = () => <Icon name={s.icon} tone={s.tone} />;\n" }]);
  assert.deepEqual(ok, []);
});

test("icon.tsx 自己声明 tone 属性不算违规", () => {
  const r = checkIconTone([{ path: "src/components/ui/icon.tsx", text: 'const X = () => <Icon tone="green" />;\n' }]);
  assert.deepEqual(r, []);
});

// —— 表面与边框（DESIGN.md R4.2） ——
const cssOne = (decl) => `:root {\n${decl}\n}\n`;

test("--border 写成 rgba → 报错（20 处 hsl(var(--border)/n) 会静默失效）", () => {
  const r = checkSurfaces([{ path: "src/index.css", text: cssOne("  --border: rgba(0,0,0,.1);") }]);
  assert.equal(r.length, 1);
  assert.equal(r[0].line, 2);
  assert.match(r[0].reason, /HSL 三角组/);
});

test("--border 写成 hsl() 带 alpha → 报错", () => {
  const r = checkSurfaces([{ path: "src/index.css", text: cssOne("  --border: hsl(215 15% 23% / .6);") }]);
  assert.equal(r.length, 1);
});

test("--border / --border-subtle 写裸三角组或 var() → 通过", () => {
  const r = checkSurfaces([
    {
      path: "src/index.css",
      text: cssOne("  --border: 210 9% 91%;\n  --border-subtle: 210 9% 93.6%;\n  --border-strong: var(--border);"),
    },
  ]);
  assert.deepEqual(r, []);
});

test("color-mix(card, border) 派生表面 → 报错（深色会退化成与 border 等重）", () => {
  const r = checkSurfaces([
    {
      path: "src/db-console.css",
      text: cssOne("  --dbx-grid-rule: color-mix(in srgb, var(--color-card) 27%, var(--color-border));"),
    },
  ]);
  assert.equal(r.length, 1);
  assert.match(r[0].reason, /网格纸/);
});

test("只含其中一个变量的 color-mix 不误报", () => {
  const r = checkSurfaces([
    { path: "src/a.css", text: cssOne("  --x: color-mix(in srgb, var(--color-card) 60%, var(--color-muted));") },
  ]);
  assert.deepEqual(r, []);
});
