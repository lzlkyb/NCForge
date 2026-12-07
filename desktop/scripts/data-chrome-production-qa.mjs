import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
/* global document, window, innerWidth, CustomEvent */
const base = process.env.QUALITY_PREVIEW_URL || 'http://127.0.0.1:1432';
const target = new URL('../../design/数据区与元数据正式验收-2026-12-05/', import.meta.url);
await mkdir(target, { recursive: true });
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, reducedMotion: 'reduce' });
page.setDefaultTimeout(15000);
const checks = [], measurements = [], errors = [];
page.on('pageerror', error => errors.push(error.message));
const record = name => { checks.push(name); console.log('PASS ' + name); };
const shot = name => page.screenshot({ path: fileURLToPath(new URL(name + '.png', target)), animations: 'disabled', timeout: 60000 });
const output = page.getByRole('dialog', { name: '导出查询结果', exact: true });
const menuItem = name => page.getByRole('menuitem', { name, exact: true });
async function closeOutput() { await page.getByRole('button', { name: '关闭输出窗口', exact: true }).click(); await output.waitFor({ state: 'hidden' }); }
async function fits(label, selector) {
  const result = await page.locator(selector).filter({ visible: true }).evaluateAll(elements => ({
    pageOverflow: document.documentElement.scrollWidth > innerWidth,
    boxes: elements.map(element => {
      const box = element.getBoundingClientRect();
      return { width: box.width, height: box.height, overflow: [...element.querySelectorAll('button,select')].filter(button => {
        const b = button.getBoundingClientRect();
        return b.width && b.height && (b.left < box.left - 1 || b.right > box.right + 1 || b.bottom > box.bottom + 1);
      }).map(button => button.getAttribute('aria-label') || button.textContent) };
    }),
  }));
  measurements.push({ label, ...result });
  assert(!result.pageOverflow, label + ' 页面溢出');
  for (const box of result.boxes) assert.deepEqual(box.overflow, [], label);
}
async function density(value) { await page.evaluate(async value => (await import('/src/lib/uiDensity.ts')).applyUiDensity(value), value); }
async function resultView(name) { await page.getByRole('button', { name: '结果视图设置', exact: true }).click(); await menuItem(name).click(); }
try {
  if (process.env.DATA_QA_ONLY !== 'meta') {
  await page.goto(base + '/ui-quality-design.html?production=1&view=table');
  await page.locator('.dbx-object-header').waitFor({ timeout: 60000 });
  await page.locator('[role=grid]:visible').first().waitFor();
  const tableTop = await page.locator('[role=grid]:visible').first().evaluate(element => element.getBoundingClientRect().top);
  measurements.push({ label: '正式表数据网格顶部', top: tableTop });
  await fits('1600 表数据', '.dbx-object-header,.dbx-result-tools'); await shot('01-表数据-正式界面');
  await page.getByRole('button', { name: '整表条件', exact: true }).click();
  await page.locator('.dbx-filter-body:visible').waitFor();
  await page.getByRole('button', { name: '手写 WHERE', exact: true }).click();
  const where = page.getByRole('textbox', { name: 'WHERE', exact: true });
  await where.fill('dr = 0');
  const originalInput = await where.elementHandle();
  for (let attempt = 0; attempt < 2; attempt++) {
    const before = await page.evaluate(() => window.__dbReview.calls.length);
    await where.press('Enter');
    await page.waitForFunction(before => window.__dbReview.calls.length > before, before);
    await page.waitForFunction(() => !document.querySelector('.dbx-table-filter-header button')?.disabled);
    assert(await originalInput.evaluate(element => element.isConnected && document.activeElement === element));
  }
  record('条件输入连续两次 Enter 查询后保留同一 DOM 和焦点');
  await page.getByRole('button', { name: '整表条件', exact: true }).click();
  await page.getByRole('button', { name: '筛选已加载行', exact: true }).click();
  const local = page.getByRole('textbox', { name: '在结果中筛选', exact: true });
  await local.fill('华东');
  await page.waitForFunction(() => document.querySelector('.dbx-result-view-state')?.textContent?.includes('华东') || [...document.querySelectorAll('[role=gridcell]')].some(element => element.textContent === '华东采购中心'));
  await local.press('Escape');
  await page.getByRole('button', { name: '导出数据', exact: true }).click();
  await menuItem('当前结果…').click(); await output.waitFor(); await shot('02-当前结果-导出范围'); await closeOutput();
  await page.getByRole('button', { name: '导出数据', exact: true }).click(); await menuItem('整表 INSERT…').click();
  await page.getByRole('dialog', { name: '导出为 INSERT 脚本', exact: true }).waitFor(); await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '导入到此表', exact: true }).click(); await page.getByRole('dialog').last().waitFor();
  await shot('03-导入-原有映射流程'); await page.keyboard.press('Escape');
  record('表数据整表条件、本页筛选、两种导出和导入入口接入真实处理器');
  await page.getByRole('button', { name: '更多结果操作', exact: true }).click();
  const secondary = page.getByRole('dialog', { name: '更多结果操作', exact: true });
  await secondary.getByRole('button', { name: '比对选项', exact: true }).click();
  await menuItem('固定为对照 A').waitFor(); await shot('04-次要操作-嵌套菜单'); await page.keyboard.press('Escape');
  assert.equal(await secondary.isVisible(), true); await page.keyboard.press('Escape');
  assert.equal(await secondary.isVisible(), false);
  for (const width of [1920, 1366, 1093, 911]) {
    await page.setViewportSize({ width, height: width === 911 ? 614 : 900 });
    for (const value of ['compact', 'standard', 'comfortable']) { await density(value); await fits(width + ' 表 ' + value, '.dbx-object-header,.dbx-result-tools'); }
    await shot('05-表数据-' + width);
  }
  await density('standard');
  await page.evaluate(async () => { const store = await import('/src/lib/dbStore.ts'); store.patchTab('review-table', { schema: 'OTHER_SCHEMA' }); });
  assert(await page.getByRole('button', { name: '导入到此表', exact: true }).isDisabled());
  await page.getByRole('button', { name: '导出数据', exact: true }).click();
  assert(await menuItem('整表 INSERT…').isDisabled()); assert(await menuItem('当前结果…').isEnabled()); await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => window.__dbReview.calls.filter(call => /^db_exec/.test(call.cmd) && /^(update|delete|insert)s/i.test(call.sql || '')).length), 0);
  record('各宽度三档密度无工具溢出，Schema 错配保护有效，未执行数据写入');
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(base + '/ui-quality-design.html?production=1');
  await page.locator('.dbx-result-toolbar-host .dbx-result-tools').waitFor({ timeout: 60000 });
  await fits('1920 SQL 合并行', '.dbx-res .dbx-result-head'); await shot('06-SQL-结果合并行');
  await page.getByRole('button', { name: '导出当前结果', exact: true }).click(); await output.waitFor(); await closeOutput();
  await resultView('放大结果区'); assert.equal(await page.locator('.dbx-console-main').getAttribute('data-focus'), 'results');
  await resultView('恢复 SQL 与结果分屏');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('ncforge-quality-sql-demo', { detail: 'multiple' })));
  const second = page.getByRole('tab', { name: /到货单复核/ }); await second.waitFor(); await second.click();
  await page.getByRole('button', { name: '更多结果操作', exact: true }).click();
  await page.getByRole('button', { name: '查看查询来源', exact: true }).click();
  const source = page.getByRole('dialog', { name: '查询来源', exact: true }); await source.waitFor();
  assert((await source.innerText()).includes('到货单复核')); await shot('07-第二份结果-查询来源'); await page.keyboard.press('Escape');
  // 收起来源后仍能回到父操作浮层，再用 Escape 返回工具栏。
  if (await secondary.isVisible()) await page.keyboard.press('Escape');
  await resultView('双栏');
  assert.equal(await page.locator('.dbx-result-panes').getAttribute('data-layout'), 'dual');
  assert.equal(await page.locator('.dbx-result-tools:visible').count(), 2); await shot('08-双栏-独立操作');
  await resultView('标签');
  await page.getByRole('button', { name: '更多结果操作', exact: true }).click();
  await page.getByRole('tab', { name: /查询 1/ }).first().click();
  assert.equal(await secondary.isVisible(), false);
  for (const width of [1366, 1093, 911]) {
    await page.setViewportSize({ width, height: 768 }); await fits(width + ' SQL', '.dbx-res .dbx-result-head'); await shot('09-SQL-' + width);
  }
  record('SQL 合并工具条、结果切换、来源、双栏和放大恢复可用，隐藏结果不残留浮层');
  await page.getByRole('button', { name: '更多结果操作', exact: true }).click();
  await page.getByRole('button', { name: '查看查询来源', exact: true }).click(); await source.waitFor();
  const sqlDocument = page.getByRole('tab', { name: /^SQL 1 ·/ });
  await sqlDocument.focus(); await sqlDocument.press('ArrowRight');
  await source.waitFor({ state: 'hidden' });
  assert(await page.getByRole('tab', { name: /^po_arriveorder/i }).getAttribute('aria-selected') === 'true');
  record('键盘切换文档关闭来源浮层');
  }
  await page.goto(base + '/ui-quality-design.html?production=1&view=table&env=prod&longNames=1&theme=dark&appearance=glass');
  await page.locator('.dbx-object-header').waitFor({ timeout: 60000 });
  await fits('911 生产长名称深色玻璃', '.dbx-object-header,.dbx-result-tools');
  assert.equal(await page.locator('.dbx-object-header .dbx-context-env').innerText(), '生产'); await shot('10-生产长名称-深色玻璃');
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('ncforge-navigate', { detail: 'meta' })));
  await page.locator('.meta-entry').first().click(); await page.locator('.meta-editor').waitFor();
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  const fields = page.locator('.meta-field-scroll'), canvas = page.locator('.meta-canvas-wrap');
  const fieldTop = await fields.evaluate(element => element.getBoundingClientRect().top);
  await shot('11-元数据-字段优先联动');
  await page.getByRole('button', { name: '放大模型', exact: true }).click();
  const zoom = await page.getByRole('button', { name: '恢复 100% 缩放', exact: true }).innerText();
  await page.getByRole('button', { name: '收起联动模型', exact: true }).click();
  await fields.locator('[data-attr=nmoney]').click();
  assert((await page.locator('.meta-property-inspector').innerText()).includes('nmoney'));
  const collapsedTop = await fields.evaluate(element => element.getBoundingClientRect().top);
  assert(fieldTop - collapsedTop > 150); await shot('12-元数据-收起模型');
  await page.getByRole('button', { name: '展开联动模型', exact: true }).click();
  assert.equal(await page.getByRole('button', { name: '恢复 100% 缩放', exact: true }).innerText(), zoom);
  assert.equal(await canvas.locator('[data-attr=nmoney]').getAttribute('aria-pressed'), 'true');
  await page.getByRole('button', { name: '更多元数据内容', exact: true }).click();
  await menuItem('组件概览').click(); await page.locator('.meta-overview').waitFor();
  await page.getByRole('button', { name: '属性字段', exact: true }).click();
  for (const width of [1366, 1093, 911]) {
    await page.setViewportSize({ width, height: 768 });
    await fits(width + ' 元数据', '.meta-canvas-bar,.meta-data-tabs'); await shot('13-元数据-' + width);
  }
  measurements.push({ label: '元数据字段区顶部', expanded: fieldTop, collapsed: collapsedTop, recovered: fieldTop - collapsedTop });
  record('元数据模型收起保留缩放和选中，字段与检查器继续联动，低频内容和窄窗可用');
  assert.deepEqual(errors, []); record('无页面运行异常');
} catch (error) { console.error(error); await shot('失败现场').catch(() => {}); throw error; }
finally { await writeFile(new URL('验收结果.json', target), JSON.stringify({ checks, measurements, errors }, null, 2)); await browser.close(); }
