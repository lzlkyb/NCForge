import { createRequire } from 'node:module';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../../desktop/package.json', import.meta.url));
const { chromium } = require('playwright');
const out = fileURLToPath(new URL('./', import.meta.url));
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
const results = [], errors = [];
page.on('pageerror', e => errors.push(e.message));
try {
  await page.route('**/src/design-preview/quality-design.tsx*', route => route.fulfill({ contentType: 'application/javascript', body: 'export {};' }));
  await page.goto('http://127.0.0.1:1437/ui-quality-design.html?view=table&variant=current', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.locator('[role=grid]').first().waitFor({ timeout: 45000 });
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('ncforge-navigate', { detail: 'settings' })));
  await page.locator('.settings-appearance-preview').first().waitFor();
  for (const theme of ['light', 'dark']) for (const material of ['classic', 'glass']) {
    await page.evaluate(async ({ theme, material }) => {
      (await import('/src/lib/theme.ts')).applyTheme(theme);
      (await import('/src/lib/appearance.ts')).applyAppearance(material);
    }, { theme, material });
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const previews = await page.locator('.settings-appearance-preview').evaluateAll(nodes => nodes.map(e => {
      const s = getComputedStyle(e), nav = getComputedStyle(e.querySelector('.appearance-preview-nav .selected'));
      return { material: e.dataset.material, primary: s.getPropertyValue('--primary').trim(), card: s.getPropertyValue('--card').trim(), reading: s.getPropertyValue('--material-reading-hsl').trim(), foreground: s.getPropertyValue('--foreground').trim(), selectedBg: nav.backgroundColor, selectedColor: nav.color };
    }));
    results.push({ theme, material, previews });
  }
} finally {
  await writeFile(out + 'appearance-preview.json', JSON.stringify({ results, errors }, null, 2));
  await browser.close();
}
console.log(JSON.stringify({ results, errors }));
