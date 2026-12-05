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
  await page.evaluate(async () => {
    const main = await (await fetch('/src/main.tsx')).text();
    const reactUrl = main.match(/from "([^"\n]*\/react\.js\?[^"\n]*)"/)[1];
    const domUrl = main.match(/from "([^"\n]*\/react-dom_client\.js\?[^"\n]*)"/)[1];
    const ReactModule = await import(reactUrl);
    const React = ReactModule.default ?? ReactModule;
    const ReactDOMModule = await import(domUrl);
    const { createRoot } = ReactDOMModule.default ?? ReactDOMModule;
    const { SearchEditPanel } = await import('/src/components/search/SearchEditPanel.tsx');
    const host = document.createElement('div');
    host.id = 'audit-search';
    host.className = 'forge-controls';
    Object.assign(host.style, { position: 'fixed', inset: '120px 40px 140px 100px', zIndex: '100', display: 'flex', border: '1px solid hsl(var(--border))' });
    document.querySelector('.app-shell').append(host);
    createRoot(host).render(React.createElement(SearchEditPanel, {
      root: 'D:\NCForge-demo\nc-purchase',
      hits: [{ path: 'OrderServiceImpl.java', line: 1, text: 'package nc.impl.po;', ranges: [] }],
      onClose: () => {}
    }));
  });
  await page.locator('#audit-search input').waitFor();
  await page.locator('#audit-search input').fill('package nc.impl.purchase;');
  await page.getByRole('button', { name: '保存 1 行', exact: true }).waitFor();
  for (const theme of ['light', 'dark']) for (const material of ['classic', 'glass']) {
    await page.evaluate(async ({ theme, material }) => {
      (await import('/src/lib/theme.ts')).applyTheme(theme);
      (await import('/src/lib/appearance.ts')).applyAppearance(material);
    }, { theme, material });
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const data = await page.getByRole('button', { name: '保存 1 行', exact: true }).evaluate(e => {
      const s = getComputedStyle(e), root = getComputedStyle(document.documentElement);
      return { color: s.color, background: s.backgroundColor, disabled: e.disabled, primary: root.getPropertyValue('--primary').trim(), primarySolid: root.getPropertyValue('--primary-solid').trim() };
    });
    results.push({ theme, material, ...data });
    await page.screenshot({ path: out + 'search-edit-' + theme + '-' + material + '.png', animations: 'disabled' });
  }
} finally {
  await writeFile(out + 'search-edit.json', JSON.stringify({ results, errors, note: 'Actual SearchEditPanel mounted in production shell; memory-only file fixture; save never invoked.' }, null, 2));
  await browser.close();
}
console.log(JSON.stringify({ results, errors }));
