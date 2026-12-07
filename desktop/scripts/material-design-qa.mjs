import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
/* global document, window, innerWidth, getComputedStyle, CustomEvent */

const base = process.env.MATERIAL_PREVIEW_URL || 'http://127.0.0.1:1432';
const production = process.argv.includes('--production');
const target = new URL(production ? '../../docs/工作台质感升级实施验收/' : '../../design/NCForge-工作台质感升级-2026-12-05/', import.meta.url);
await mkdir(target, { recursive: true });
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const checks = [], measurements = [], errors = [];
const record = name => { checks.push(name); console.log('PASS ' + name); };
const capture = (page, name) => page.screenshot({ path: fileURLToPath(new URL(name + '.png', target)), animations: 'disabled', timeout: 60000 });
async function ready(page, scene) {
  if (!production) await page.locator('.material-review-bar').waitFor({ timeout: 60000 });
  await page.locator(scene === 'meta' ? '.meta-editor-toolbar:visible' : scene === 'table' ? '.dbx-object-header:visible' : '.dbx-execution-bar:visible').waitFor({ timeout: 60000 });
  await page.locator(scene === 'meta' ? '.meta-field-table tbody tr[data-attr=vbillcode]' : '[role=grid]:visible').first().waitFor();
  await page.evaluate(() => document.fonts.ready);
}
async function fits(page, label, selector) {
  const result = await page.locator(selector).filter({ visible: true }).evaluateAll(elements => ({
    pageOverflow: document.documentElement.scrollWidth > innerWidth,
    boxes: elements.map(element => {
      const box = element.getBoundingClientRect();
      return { width: box.width, height: box.height, outside: [...element.querySelectorAll('button,select')].filter(button => {
        // Result tabs intentionally scroll; their content may extend beyond the clipped strip.
        if (button.closest('.dbx-rtabs')) return false;
        const b = button.getBoundingClientRect();
        return b.width && b.height && (b.left < box.left - 1 || b.right > box.right + 1 || b.bottom > box.bottom + 1);
      }).map(button => button.getAttribute('aria-label') || button.textContent) };
    }),
  }));
  measurements.push({ label, ...result });
  assert(!result.pageOverflow, label + ' 页面横向溢出');
  for (const box of result.boxes) assert.deepEqual(box.outside, [], label + ' 操作越界');
}
async function material(page, theme, appearance, density) {
  if (production) {
    await page.evaluate(async ({ theme, appearance, density }) => {
      const material = await import('/src/lib/appearance.ts');
      const themes = await import('/src/lib/theme.ts');
      const densities = await import('/src/lib/uiDensity.ts');
      material.applyAppearance(appearance);
      if (document.documentElement.classList.contains('dark') !== (theme === 'dark')) themes.toggleTheme();
      densities.applyUiDensity(density);
    }, { theme, appearance, density });
    await page.waitForFunction(a => document.documentElement.dataset.uiStyle === a, appearance);
    return;
  }
  const toggle = page.locator('.material-review-bar').getByRole('button', { name: theme === 'dark' ? '切换深色' : '切换浅色', exact: true });
  if (await toggle.count()) await toggle.click();
  await page.getByRole('combobox', { name: '界面材质', exact: true }).selectOption(appearance);
  await page.getByRole('combobox', { name: '界面密度', exact: true }).selectOption(density);
  await page.waitForFunction(({ theme, appearance, density }) =>
    document.documentElement.dataset.uiStyle === appearance &&
    document.documentElement.dataset.uiDensity === density &&
    document.documentElement.classList.contains('dark') === (theme === 'dark'), { theme, appearance, density });
}
async function materialIdentity(page, scene) {
  const input = page.locator(scene === 'meta' ? '.meta-search input' : 'input.dbx-side-filter').first();
  const inputNode = await input.elementHandle();
  const content = await input.inputValue();
  const reading = await page.locator('.wb-main').first().elementHandle();
  const styles = selector => page.locator(selector).first().evaluate(el => {
    const css = getComputedStyle(el), rect = el.getBoundingClientRect();
    return { background: css.backgroundColor, image: css.backgroundImage, blur: css.backdropFilter,
      shadow: css.boxShadow, border: css.borderBottomColor, color: css.color,
      geometry: [rect.x, rect.y, rect.width, rect.height] };
  });
  const isTranslucent = color => /rgba\([^)]*,\s*0\./.test(color) || /\/\s*0\./.test(color);
  for (const theme of ['light', 'dark']) {
    const variants = {};
    for (const appearance of ['classic', 'glass']) {
      await material(page, theme, appearance, 'standard');
      const shell = await styles('.app-shell'), header = await styles('.app-header');
      const nav = await styles('.app-side'), body = await styles('.wb-main');
      const action = scene === 'meta' ? null : await styles(scene === 'db' ? '.dbx-execution-primary .dbx-runsplit' : '.dbx-btn.pri');
      assert.equal(shell.blur, 'none', '外围不使用持续背景模糊');
      assert.equal(body.blur, 'none', '正文不使用背景模糊');
      assert(!isTranslucent(body.background) && body.background !== 'rgba(0, 0, 0, 0)', '正文工作面必须不透明');
      assert.equal(isTranslucent(header.background), appearance === 'glass', '顶部玻璃材质应保留半透明');
      assert.equal(isTranslucent(nav.background), appearance === 'glass', '导航玻璃材质应保留半透明');
      if (appearance === 'glass') assert(shell.image.includes('radial-gradient'), '玻璃应保留柔光底色');
      else assert.equal(shell.image, 'none', '经典不使用玻璃柔光');
      if (scene === 'table') {
        await page.getByRole('button', { name: '导出数据', exact: true }).click();
        await page.getByRole('menuitem', { name: '当前结果…', exact: true }).waitFor();
        const menu = await styles('.wb-ctx[role=menu],.ui-surface[role=menu]');
        assert.equal(menu.blur, appearance === 'glass' ? 'blur(14px)' : 'none', '导出菜单按材质使用磨砂');
        await page.keyboard.press('Escape');
      }
      let popup = null;
      if (!production || scene === 'table') {
        if (production) {
          await page.getByRole('button', { name: '导出数据', exact: true }).click();
          await page.getByRole('menuitem', { name: '当前结果…', exact: true }).click();
        } else await page.getByRole('button', { name: '方案说明', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: production ? '导出查询结果' : '工作台质感升级说明', exact: true });
        await dialog.waitFor();
        popup = await dialog.evaluate(el => ({ blur: getComputedStyle(el).backdropFilter, shadow: getComputedStyle(el).boxShadow }));
        assert.equal(popup.blur, appearance === 'glass' && !production ? 'blur(14px)' : 'none', '复杂输出任务保持实底，轻量模态按材质使用磨砂');
        if (production) await page.getByRole('button', { name: '关闭输出窗口', exact: true }).click();
        else await dialog.getByRole('button', { name: '开始查看', exact: true }).click();
      }
      variants[appearance] = { shell, header, nav, body, action, popup };
      if (scene === 'table') await capture(page, (theme === 'light' ? (appearance === 'classic' ? '14-table-light-classic' : '15-table-light-glass') : (appearance === 'classic' ? '16-table-dark-classic' : '17-table-dark-glass')));
      if (theme === 'light' && appearance === 'glass' && scene !== 'table') await capture(page, scene === 'meta' ? '18-meta-light-glass' : '19-sql-light-glass');
    }
    assert.deepEqual(variants.classic.body.geometry, variants.glass.body.geometry, '切换材质不改变工作区尺寸');
    if (scene !== 'meta') assert.notEqual(variants.classic.action.background, variants.glass.action.background, '主操作应保留不同材质');
    // Layout upgrades may change separators, but must never replace the glass optical base.
    if (!production) {
    const upgraded = await styles(scene === 'meta' ? '.meta-field-table td' : '.dbx-gc');
    await page.getByRole('button', { name: '当前界面', exact: true }).click();
    assert.equal((await styles('.app-shell')).image, variants.glass.shell.image);
    const current = await styles(scene === 'meta' ? '.meta-field-table td' : '.dbx-gc');
    assert.notEqual(upgraded.border, current.border, '玻璃当前/升级对照保留层级调整');
    await page.getByRole('button', { name: '升级方案', exact: true }).click();
    }
    assert(await reading.evaluate(el => el.isConnected), '材质与方案切换保留工作区');
    assert(await inputNode.evaluate(el => el.isConnected), '材质与方案切换保留输入节点');
    assert.equal(await input.inputValue(), content);
    measurements.push({ label: scene + ' ' + theme + ' 材质独立性', variants });
  }
  await material(page, 'light', 'classic', 'standard');
  record(scene + ' 明暗玻璃柔光、半透明框架、独立按钮与浮层磨砂；实底正文和会话尺寸保留');
}
async function compare(page, scene) {
  const input = page.locator(scene === 'meta' ? '.meta-search input' : 'input.dbx-side-filter').first();
  const handle = await input.elementHandle();
  const original = await input.inputValue();
  await input.fill(scene === 'meta' ? '到货' : 'po_arrive');
  const selector = scene === 'meta' ? '.meta-field-table' : '.dbx-grid';
  const node = await page.locator(selector).first().elementHandle();
  const color = () => page.locator('.wb-root').first().evaluate(el => getComputedStyle(el).boxShadow);
  await page.getByRole('button', { name: '当前界面', exact: true }).click();
  const before = await color();
  if (scene === 'table') { await input.fill(original); await capture(page, '01-table-current'); await input.fill('po_arrive'); }
  await page.getByRole('button', { name: '升级方案', exact: true }).click();
  const after = await color();
  assert.notEqual(before, after, '视觉方案应有实际计算样式变化');
  assert(await node.evaluate(el => el.isConnected), '对照不应重建工作区');
  assert(await handle.evaluate(el => el.isConnected), '对照不应替换输入 DOM');
  assert.equal(await input.inputValue(), scene === 'meta' ? '到货' : 'po_arrive');
  await input.fill(original);
  record(scene + ' 当前/升级切换生效，输入和工作区 DOM 保留');
}
let active;
async function sqlState(page, value) {
  if (production) await page.evaluate(value => window.dispatchEvent(new CustomEvent('ncforge-quality-sql-demo', { detail: value })), value);
  else await page.getByRole('combobox', { name: 'SQL 示例状态', exact: true }).selectOption(value);
}
try {
  // Separate contexts prevent fixture scene/theme changes sharing application localStorage.
  for (const scene of ['table', 'db', 'meta']) {
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, reducedMotion: 'reduce' });
    const page = active = await context.newPage();
    page.setDefaultTimeout(15000);
    page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', error => errors.push(scene + ': ' + error.message));
    await page.goto(base + (production ? '/ui-quality-design.html?production=1&' : '/workbench-material-design.html?') + 'scene=' + scene + (scene === 'table' ? '&view=table' : ''));
    await ready(page, scene);
    if (!production) await compare(page, scene);
    else {
      assert.equal(await page.locator('.material-review-bar').count(), 0);
      assert.equal(await page.locator('html').getAttribute('data-material-preview'), null);
      record(scene + ' 正式入口不依赖设计标记或控制栏');
    }
    await capture(page, scene === 'table' ? '02-table-proposed' : scene === 'db' ? '03-sql-proposed' : '04-meta-proposed');
    await materialIdentity(page, scene);
    if (scene === 'table') {
      const item = name => page.getByRole('menuitem', { name, exact: true });
      await page.getByRole('button', { name: '导出数据', exact: true }).click();
      await item('当前结果…').waitFor();
      await capture(page, '05-export-menu');
      await item('当前结果…').click();
      const output = page.getByRole('dialog', { name: '导出查询结果', exact: true });
      await output.waitFor();
      assert.notEqual(await output.evaluate(el => getComputedStyle(el).boxShadow), 'none');
      await page.getByRole('button', { name: '关闭输出窗口', exact: true }).click();
      await page.getByRole('button', { name: '导入到此表', exact: true }).click();
      const importing = page.getByRole('dialog', { name: '导入数据到 PO_ARRIVEORDER', exact: true });
      await importing.waitFor();
      await importing.locator('input[type=file]').setInputFiles({ name: '到货单示例.csv', mimeType: 'text/csv', buffer: Buffer.from(['VBILLCODE,ORG_NAME,NMONEY', 'DH26111085,华东采购中心,15340', ''].join(String.fromCharCode(10))) });
      await importing.getByText('列映射', { exact: true }).waitFor();
      await capture(page, '06-import-mapping');
      await page.keyboard.press('Escape');
      await importing.waitFor({ state: 'hidden' });
      await page.locator('[role=gridcell][id$="-0-2"]').first().dblclick();
      await page.locator('.dbx-gedit').fill('华东采购中心 · 设计稿');
      await page.locator('.dbx-gedit').press('Enter');
      await page.keyboard.press('Control+s');
      await page.locator('.dbx-writeback-review').waitFor();
      await capture(page, '07-local-draft-review');
      assert.equal(await page.evaluate(() => window.__dbReview.calls.filter(call => /^db_exec/.test(call.cmd) && /^(update|insert|delete)\s/i.test(call.sql || '')).length), 0);
      await page.getByRole('button', { name: '关闭复核，保留草稿', exact: true }).click();
      record('表数据真实导出、导入映射、本地草稿复核可用；确认前无数据写入');
    }
    if (scene === 'db') {
      await sqlState(page, 'running');
      await page.getByRole('button', { name: '停止', exact: true }).waitFor();
      await material(page, 'dark', 'classic', 'standard');
      await capture(page, '08-sql-running-dark');
      await page.getByRole('button', { name: '停止', exact: true }).click();
      await sqlState(page, 'pending');
      await page.getByRole('button', { name: /^提交/ }).first().waitFor();
      await capture(page, '09-sql-pending-dark');
      await sqlState(page, 'multiple');
      await page.getByRole('tab', { name: /到货单复核/ }).click();
      record('SQL 等待、停止、待提交和多结果交互可用');
    }
    if (scene === 'meta') {
      const fields = page.locator('.meta-field-scroll');
      const before = await fields.evaluate(el => el.getBoundingClientRect().top);
      await fields.locator('[data-attr=nmoney]').click();
      assert((await page.locator('.meta-property-inspector').innerText()).includes('nmoney'));
      await page.getByRole('button', { name: '收起联动模型', exact: true }).click();
      assert(before - await fields.evaluate(el => el.getBoundingClientRect().top) > 150);
      await capture(page, '10-meta-fields-focus');
      await page.getByRole('button', { name: '展开联动模型', exact: true }).click();
      assert.equal(await page.locator('.meta-canvas-wrap [data-attr=nmoney]').getAttribute('aria-pressed'), 'true');
      if (!production) {
      await page.getByRole('button', { name: '方案说明', exact: true }).click();
      const notes = page.getByRole('dialog', { name: '工作台质感升级说明', exact: true });
      await notes.waitFor();
      await notes.getByRole('combobox', { name: '资源对象排版', exact: true }).selectOption('technical');
      await notes.getByRole('button', { name: '开始查看', exact: true }).click();
      }
      record(production ? '元数据字段/检查器联动、模型折叠和选中保留可用' : '元数据字段/检查器联动、模型折叠和选中保留、说明浮层可用');
    }
    const bars = scene === 'meta' ? '.meta-canvas-bar,.meta-data-tabs' : scene === 'table' ? '.dbx-object-header,.dbx-result-tools' : '.dbx-res .dbx-result-head';
    for (const theme of ['light', 'dark']) for (const appearance of ['classic', 'glass']) for (const density of ['compact', 'standard', 'comfortable']) {
      await material(page, theme, appearance, density);
      await fits(page, [scene, theme, appearance, density].join(' '), bars);
      if (scene === 'meta') {
        const height = await page.locator('.meta-field-table tbody tr[data-attr=vbillcode]').evaluate(el => el.getBoundingClientRect().height);
        measurements.push({ label: '字段行高 ' + density, height });
        assert(height >= { compact: 22, standard: 26, comfortable: 30 }[density]);
      }
    }
    if (scene === 'meta') await capture(page, '11-meta-dark-glass');
    for (const width of [1366, 1093, 911]) {
      await page.setViewportSize({ width, height: 768 });
      for (const density of ['compact', 'standard', 'comfortable']) {
        await material(page, 'light', 'classic', density);
        await fits(page, scene + ' ' + width + ' ' + density, bars);
      }
      if (width === 911 && scene === 'table') await capture(page, '12-table-911');
    }
    record(scene + ' 明暗/实色玻璃/三密度及1366、1093、911宽度无页面和操作区溢出');
    await context.close();
  }
  const context = await browser.newContext();
  const page = active = await context.newPage();
  await page.goto(base + '/ui-quality-design.html?production=1&view=table');
  await page.locator('.dbx-object-header').waitFor({ timeout: 60000 });
  assert.equal(await page.locator('html').getAttribute('data-material-preview'), null);
  assert.equal(await page.locator('.material-review-bar').count(), 0);
  assert(!await page.locator('html').evaluate(el => el.classList.contains('material-preview')));
  assert.notEqual(await page.locator('.wb-root').evaluate(el => getComputedStyle(el).boxShadow), 'none');
  record('正式界面接入升级层级，不载入设计稿控制栏');
  assert.deepEqual(errors, []);
  record('三场景无页面运行异常');
} catch (error) {
  if (active && !active.isClosed()) await capture(active, 'failure').catch(() => {});
  throw error;
} finally {
  await writeFile(new URL('验收结果.json', target), JSON.stringify({ checks, measurements, errors }, null, 2));
  await browser.close();
}
