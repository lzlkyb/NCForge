// Production React components, memory fixtures only. No database/service/file writes.
/* global document, innerWidth */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const out = new URL('../../docs/UI-UX验收-2026-12-04/', import.meta.url);
await mkdir(out, {recursive:true});
const browser = await chromium.launch({headless:true,channel:'msedge'});
const page = await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});
const errors=[], results=[], matrix=[];
page.on('pageerror',error=>errors.push(error.message));
page.setDefaultTimeout(15000);
const check=(name,result)=>{assert.ok(result,name);results.push(name);};
const shot=async name=>page.screenshot({path:fileURLToPath(new URL(name+'.png',out)),animations:'disabled'});
try {
  await page.goto(process.env.NCFORGE_UX_URL || 'http://127.0.0.1:1425/ux-governance-preview.html');
  await page.getByRole('heading',{name:'NCForge · 提示与交互回归'}).waitFor();
  await page.getByRole('button',{name:'校验并继续',exact:true}).click();
  check('表单错误就地显示并聚焦第一处',await page.locator('input[aria-invalid="true"]').first().evaluate(el=>el===document.activeElement));
  check('普通表单校验不生成全局通知',await page.locator('.toast').count()===0);
  await shot('validation-light');
  await page.getByRole('button',{name:'重复事件 10 次',exact:true}).click();
  check('10次同事件只展示一张浮层',await page.locator('.toast').count()===1);
  check('重复次数可查',await page.locator('.ui-toast-repeat').textContent()==='重复 10 次');
  await shot('notification-light');
  await page.locator('.toast button[aria-label="关闭"]').click();
  await page.locator('.toast').waitFor({state:'detached'});
  await page.getByRole('button',{name:'模拟 51 条错误',exact:true}).click();
  await page.locator('.ui-toast-summary').waitFor();
  await page.getByRole('button',{name:'收起全部',exact:true}).click();
  check('51条收起后无残留摘要',await page.locator('[aria-label="通知"]').textContent()==='');
  await page.getByRole('button',{name:'模拟失败任务',exact:true}).click();
  check('失败任务显示待查看',await page.locator('.op-status').textContent().then(t=>t.includes('1 待查看')));
  await page.getByRole('button',{name:'运行任务',exact:true}).click();
  await page.getByRole('button',{name:'标为已查看',exact:true}).click();
  check('查看不修改失败结果',await page.locator('.op-row[data-status="failed"]').count()===1);
  check('查看后待查看计数解除',!await page.locator('.op-status').textContent().then(t=>t.includes('待查看')));
  await shot('reviewed-task-light');
  await page.getByRole('button',{name:'通知记录',exact:true}).click();
  check('收起后仍保留最近50条历史',await page.locator('.op-notification').count()===50);
  await shot('notification-history-light');
  await page.keyboard.press('Escape');
  check('Escape关闭并归还任务入口焦点',await page.locator('.op-status').evaluate(el=>el===document.activeElement));
  const alert=page.locator('.sv-alert-disclosure').first();
  const toggle=alert.getByRole('button',{name:/^收起.*详情$/});
  await toggle.click();
  check('风险收起后保留风险标题和处理入口',await alert.getByText('运行中的代码不是最新',{exact:true}).count()===1 && await alert.getByRole('button',{name:'重启服务',exact:true}).count()===1);
  await alert.getByRole('button',{name:/^展开.*详情$/}).click();
  for(const theme of ['light','dark']) for(const style of ['classic','glass']) for(const density of ['compact','standard','comfortable']) {
    await page.evaluate(({theme,style,density})=>{document.documentElement.classList.toggle('dark',theme==='dark');document.documentElement.dataset.uiStyle=style;document.documentElement.dataset.uiDensity=density;},{theme,style,density});
    const geometry=await page.evaluate(()=>({bodyOverflow:document.documentElement.scrollWidth>innerWidth,buttons:[...document.querySelectorAll('.ux-fixture button')].filter(el=>el.offsetWidth>0).some(el=>el.getBoundingClientRect().right>innerWidth+1)}));
    assert.equal(geometry.bodyOverflow,false,'matrix body overflow '+theme+style+density);
    assert.equal(geometry.buttons,false,'matrix controls overflow '+theme+style+density);
    matrix.push({theme,style,density,...geometry});await shot([theme,style,density].join('-'));
  }
  for(const scale of [1,1.25,1.5]) {
    await page.setViewportSize({width:Math.round(1366/scale),height:Math.round(768/scale)});
    await page.evaluate(()=>{document.documentElement.classList.remove('dark');document.documentElement.dataset.uiStyle='classic';document.documentElement.dataset.uiDensity='comfortable';});
    await page.getByRole('button',{name:'运行任务',exact:true}).click();
    const rect=await page.locator('.op-panel').boundingBox();
    check('有效视口 '+scale+'x 下任务面板可访问',rect.x>=0 && rect.y>=0 && rect.x+rect.width<=Math.round(1366/scale)+1 && rect.y+rect.height<=Math.round(768/scale)+1);
    await shot('effective-scale-'+scale);
    await page.keyboard.press('Escape');
  }
  check('无未处理前端异常',errors.length===0);
  await writeFile(new URL('results.json',out),JSON.stringify({results,matrix,errors,note:'Browser effective viewports approximate scaling; Windows/WebView2 native DPI and real IPC are not covered.'},null,2));
  console.log(JSON.stringify({passed:results.length,matrix:matrix.length,errors,artifacts:fileURLToPath(out)}));
} finally { await browser.close(); }
