import { chromium } from 'playwright';
/* global document, window, getComputedStyle */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const base = process.env.QUALITY_PREVIEW_URL || 'http://127.0.0.1:1432';
const output = new URL('../../docs/文字清晰度P0验收-2026-12-05/', import.meta.url);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const checks = [], errors = [];
try {
  for (const [name, width, height, dpr, theme, density] of [
    ['standard-light-100', 1366, 768, 1, 'light', 'standard'],
    ['compact-dark-125', 1093, 614, 1.25, 'dark', 'compact'],
    ['comfortable-light-150', 911, 512, 1.5, 'light', 'comfortable'],
    ['standard-dark-fullhd', 1920, 1080, 1, 'dark', 'standard'],
  ]) {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr, reducedMotion: 'reduce' });
    try {
      const page = await context.newPage(); page.setDefaultTimeout(20000);
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(`${base}/ui-quality-design.html?scene=settings&theme=${theme}&density=${density}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.getByRole('button', { name: '当前真实 UI', exact: true }).click();
      await page.locator('.wb-settings-nav').getByRole('button', { name: '诊断日志', exact: true }).click();
      await page.getByRole('button', { name: '打开对照', exact: true }).click();
      const panel = page.getByRole('dialog', { name: '文字清晰度对照', exact: true });
      await panel.getByText('Noto Sans SC：加载成功', { exact: true }).waitFor();
      await panel.getByText('JetBrains Mono：加载成功', { exact: true }).waitFor();
      assert.equal(await panel.locator('.display-reference-text').count(), 9);
      const metrics = await panel.locator('.display-reference-text').evaluateAll(nodes => nodes.map(node => {
        const style = getComputedStyle(node); return { size: style.fontSize, weight: style.fontWeight, transform: style.transform };
      }));
      assert(metrics.every(item => item.size === '13px' && item.transform === 'none'));
      assert.deepEqual(metrics.map(item => item.weight), ['400', '500', '600', '400', '500', '600', '400', '500', '600']);
      const footer = await panel.locator('footer').boundingBox();
      assert(footer && footer.y >= 0 && footer.y + footer.height <= height);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await panel.getByRole('button', { name: '重新采样', exact: true }).click();
      await panel.getByText('JetBrains Mono：加载成功', { exact: true }).waitFor();
      await page.screenshot({ path: fileURLToPath(new URL(name + '.png', output)), animations: 'disabled' });
      await page.keyboard.press('Escape'); await panel.waitFor({ state: 'hidden' });
      await page.getByRole('button', { name: '打开对照', exact: true }).click();
      await panel.waitFor();
      await panel.getByRole('button', { name: '导出诊断包', exact: true }).click();
      await page.getByRole('dialog', { name: '导出诊断包', exact: true }).waitFor();
      assert.equal(await page.locator('[role=dialog]:visible').count(), 1);
      checks.push({ name, dpr, metrics, result: 'PASS' }); console.log(name + ': PASS');
    } finally { await context.close(); }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await writeFile(new URL('验收结果.json', output), JSON.stringify({ checks, errors, boundary: 'Chromium production components; not target RDP/WebView2 validation' }, null, 2));
}
