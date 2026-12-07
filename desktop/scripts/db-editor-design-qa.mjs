/* global document, innerWidth, innerHeight -- executed inside page.evaluate callbacks */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { chromium } from 'playwright';

const folder = fileURLToPath(new URL('../../docs/数据库编辑区设计稿-2026-12-04/', import.meta.url));
const origin = process.env.NCFORGE_DESIGN_URL || 'http://127.0.0.1:1437';
await mkdir(folder, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const checks = [], errors = [], sizes = [];
const check = (name, value) => { assert.ok(value, name); checks.push(name); };
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(origin + '/db-editor-design.html?screen=sql', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.locator('.ed-code .view-line').first().waitFor({ timeout: 45000 });
  await page.locator('.dbx-console [role="grid"]').first().waitFor({ state: 'attached' });
  await page.evaluate(() => document.fonts.ready);
  const nav = page.getByRole('navigation', { name: '设计稿状态' });
  const state = label => nav.getByRole('button', { name: label, exact: true }).click();
  const screenshot = name => page.screenshot({ path: path.join(folder, name + '.png') });
  check('真实外壳、Monaco 和 28 行结果已加载', await page.locator('.app-header').count() === 1 && await page.locator('.ed-data tbody tr').count() === 28);
  check('执行范围直接可见', await page.locator('.ed-scope').isVisible());
  await screenshot('01-SQL查询');

  await page.locator('.ed-layout').getByRole('button', { name: '编辑', exact: true }).click();
  let layout = await page.locator('.ed-result-header').boundingBox();
  check('专注编辑后布局切换仍在窗口内', layout.y + layout.height < 870);
  await page.locator('.ed-layout').getByRole('button', { name: '结果', exact: true }).click();
  check('专注结果可切回', await page.locator('.ed-editor-wrap').isHidden());
  await page.locator('.ed-layout').getByRole('button', { name: '分屏', exact: true }).click();
  await page.locator('.ed-code textarea.inputarea').focus();
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('Control+Shift+ArrowDown');
  check('SQL 选区改变执行入口', (await page.locator('.ed-run-group').innerText()).includes('执行选中'));
  await page.keyboard.press('ArrowLeft');
  await page.locator('.ed-run-group>.ed-btn').click();
  check('执行具有可停止状态', (await page.locator('.ed-run-group').innerText()).includes('停止执行'));
  await page.getByRole('button', { name: '执行当前语句', exact: true }).waitFor();
  await page.getByRole('button', { name: '历史', exact: true }).click();
  check('历史默认提供光标插入', await page.getByRole('button', { name: '插入光标处', exact: true }).isVisible());
  await page.getByRole('button', { name: '关闭历史', exact: true }).click();

  await state('变更复核');
  await page.locator('.ed-review').waitFor();
  check('复核展示 2 行 3 字段', (await page.locator('.ed-review .ed-panel-title').innerText()).includes('2 行 · 3 个字段'));
  await screenshot('02-变更复核');
  await page.getByRole('button', { name: 'SQL 预览', exact: true }).click();
  check('SQL 预览包含主键和原值条件', (await page.locator('.ed-sql-preview').innerText()).includes("AND ORG_NAME = '华东采购中心'"));
  await page.getByRole('button', { name: '收起复核，保留草稿', exact: true }).click();
  check('关闭复核保留草稿', (await page.locator('.ed-draft-bar').innerText()).includes('2 行待写回'));
  await screenshot('06-本地草稿');
  await page.keyboard.press('Control+s');
  check('Ctrl+S 先进入复核', await page.locator('.ed-review').isVisible());
  await page.keyboard.press('Escape');

  await state('长文本编辑');
  await screenshot('03-长文本编辑');
  await page.getByRole('textbox', { name: '单元格完整值', exact: true }).fill('华东采购中心（集团总部）');
  await page.getByRole('button', { name: '应用到草稿', exact: false }).click();
  check('长文本一次应用即进入草稿', await page.locator('.ed-detail').count() === 0 && (await page.locator('[data-ed-cell="0-2"]').innerText()) === '华东采购中心（集团总部）');
  await state('长文本编辑');
  await page.getByRole('textbox', { name: '单元格完整值', exact: true }).fill('绑定原单元格');
  await page.locator('[data-ed-cell="2-2"]').click();
  await page.getByRole('button', { name: '应用到草稿', exact: false }).click();
  check('完整值编辑绑定原格，不随网格选择串写', (await page.locator('[data-ed-cell="0-2"]').innerText()) === '绑定原单元格' && (await page.locator('[data-ed-cell="2-2"]').innerText()) === '苏州制造基地');
  await state('长文本编辑');
  await page.getByRole('textbox', { name: '单元格完整值', exact: true }).fill('快捷键包含最新输入');
  await page.keyboard.press('Control+s');
  check('Ctrl+S 复核包含尚未应用的完整值输入', (await page.locator('.ed-diff').innerText()).includes('快捷键包含最新输入'));
  await page.keyboard.press('Escape');
  await page.locator('[data-ed-cell="2-2"]').dblclick();
  await page.getByRole('textbox', { name: '编辑第 3 行 ORG_NAME', exact: true }).fill('只修改当前格');
  await page.keyboard.press('Enter');
  check('单格编辑不改变邻格', (await page.locator('[data-ed-cell="2-2"]').innerText()) === '只修改当前格' && (await page.locator('[data-ed-cell="3-2"]').innerText()) === '杭州事业部');

  await state('粘贴检查');
  await screenshot('04-粘贴检查');
  await page.getByRole('button', { name: '取消粘贴', exact: true }).first().click();
  check('取消粘贴无草稿', await page.locator('.ed-draft-bar').count() === 0);
  await page.getByRole('button', { name: '粘贴检查', exact: true }).first().click();
  await page.getByRole('button', { name: '仅应用可用的 16 格', exact: true }).click();
  check('部分应用必须显式选择，坐标保持', await page.locator('[data-changed]').count() === 16 && (await page.locator('[data-ed-cell="0-0"]').innerText()) === 'DH26111085');

  await state('变更复核');
  await page.getByRole('button', { name: '写回 2 行', exact: true }).click();
  check('写回后保留待提交状态', (await page.locator('.ed-transaction').innerText()).includes('待提交') && await page.locator('.ed-draft-bar').count() === 0);
  await screenshot('05-写回后待提交');
  await page.getByRole('button', { name: '收起事务说明', exact: true }).click();
  check('关闭说明不清除事务状态', (await page.locator('.ed-transaction').innerText()).includes('待提交'));
  await page.getByRole('button', { name: '提交当前会话', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '提交当前会话', exact: true }).click();
  check('演示提交后保留新值', (await page.locator('[data-ed-cell="0-2"]').innerText()) === '华东采购中心（总部）' && await page.locator('.ed-transaction').count() === 0);

  for (const viewport of [{width:1366,height:768},{width:1440,height:900},{width:1920,height:1080}]) {
    await page.setViewportSize(viewport);
    await state('变更复核');
    const metric = await page.evaluate(() => {
      const grid = document.querySelector('.ed-table-scroll').getBoundingClientRect();
      const primary = [...document.querySelectorAll('.ed-review button')].find(el=>el.textContent.includes('写回 ')).getBoundingClientRect();
      return {width:innerWidth,height:innerHeight,documentWidth:document.documentElement.scrollWidth,gridHeight:grid.height,primaryRight:primary.right,primaryBottom:primary.bottom};
    });
    sizes.push(metric);
    check(viewport.width + '×' + viewport.height + ' 无整页横向溢出，主操作可见', metric.documentWidth <= metric.width && metric.gridHeight >= 90 && metric.primaryRight <= metric.width && metric.primaryBottom <= metric.height);
    if(viewport.width===1366)await screenshot('07-1366窄屏复核');
  }
  await page.setViewportSize({width:1440,height:900});
  await state('变更复核');
  await page.getByRole('button', { name: '收起复核，保留草稿', exact: true }).click();
  await page.getByRole('button', { name: '筛选条件', exact: true }).click();
  await page.getByPlaceholder('筛选已加载的 28 行…').fill('不存在的采购组织');
  check('筛选空态有恢复入口', await page.getByRole('button', { name: '清除筛选', exact: true }).isVisible());
  check('浏览器无脚本或控制台错误', errors.length === 0);
  const report={checks,sizes,errors,screenshotViewport:'1440×900 @ 1x',scope:'设计预览；模拟 IPC；未连接真实数据库'};
  await writeFile(path.join(folder,'verification.json'),JSON.stringify(report,null,2));
  console.log(JSON.stringify({passed:checks.length,sizes,errors,folder},null,2));
} catch (error) {
  await writeFile(path.join(folder,'qa-failure.json'),JSON.stringify({error:error.message,checks,errors},null,2));
  throw error;
} finally { await browser.close(); }
