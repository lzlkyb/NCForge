import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkThemePairs } from './token-layers.mjs';

test('共享给外观预览的调色板仍受明暗配对门禁约束', () => {
  const css = ':root, .preview-light {\n  --foreground: 0 0% 0%;\n  --brand: 160 30% 30%;\n}\n.dark, .preview-dark {\n  --foreground: 0 0% 100%;\n}\n';
  assert.deepEqual(checkThemePairs(css).missingInDark.map(item => item.token), ['--brand']);
});

test('嵌套选择器中的 :root 不应被误当作根调色板', () => {
  const css = ':is(.other, :root, .third) {\n  --unrelated: 0 0% 0%;\n}\n:root {\n  --foreground: 0 0% 0%;\n}\n.dark {\n  --foreground: 0 0% 100%;\n}\n';
  assert.deepEqual(checkThemePairs(css).missingInDark, []);
});
