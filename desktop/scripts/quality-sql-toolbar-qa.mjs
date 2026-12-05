import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
/* global document, innerWidth, getComputedStyle */
const base=process.env.QUALITY_PREVIEW_URL||'http://127.0.0.1:1432';
const target=new URL('../../design/NCForge-全局体验交互设计稿-2026-12-05/工具栏紧凑版验收/',import.meta.url);
await mkdir(target,{recursive:true});
const browser=await chromium.launch({headless:true,channel:'msedge'});
const page=await browser.newPage({viewport:{width:1920,height:1080},reducedMotion:'reduce'});
page.setDefaultTimeout(15000);
const errors=[],checks=[],measurements=[];
page.on('pageerror',error=>errors.push(error.message));
const record=name=>{checks.push(name);console.log('PASS '+name);};
const toolbar=page.getByRole('toolbar',{name:'SQL 工具栏',exact:true});
const shot=name=>page.screenshot({path:fileURLToPath(new URL(name+'.png',target)),animations:'disabled'});
async function measure(label){
 const result=await toolbar.evaluate(element=>{
  const box=element.getBoundingClientRect();
  const overflow=Array.from(element.querySelectorAll('button,summary')).filter(node=>{
   const r=node.getBoundingClientRect();return r.width>0&&r.height>0&&(r.x<box.x-1||r.right>box.right+1||r.y<box.y-1||r.bottom>box.bottom+1);
  }).map(node=>node.getAttribute('aria-label')||node.textContent);
  return {height:box.height,width:box.width,overflow,pageOverflow:document.documentElement.scrollWidth>innerWidth,controlHeight:getComputedStyle(element).getPropertyValue('--h-control').trim()};
 });
 measurements.push({label,...result});
 assert.deepEqual(result.overflow,[],label+' 控件超出工具栏');assert(!result.pageOverflow,label+' 页面横向溢出');
 return result;
}
async function state(value){await page.getByLabel('SQL 状态演示',{exact:true}).selectOption(value);}
try{
 await page.goto(base+'/ui-quality-design.html?scene=db',{waitUntil:'domcontentloaded',timeout:60000});
 await page.getByLabel('SQL 状态演示',{exact:true}).waitFor({timeout:60000});
 await toolbar.locator('.dbx-run-action:enabled').waitFor();await page.evaluate(()=>document.fonts.ready);
 await page.getByRole('button',{name:'当前真实 UI',exact:true}).click();
 const before=await measure('1920 标准 当前真实UI');await shot('00-当前双层工具栏');
 await page.getByRole('button',{name:'优化方案',exact:true}).click();
 const after=await measure('1920 标准 优化方案');assert(after.height<=44);assert(after.height<before.height*.65);
 await shot('01-单行工具栏-1920');record('标准工具栏高度不超过44px，且至少减少35%');
 await page.getByRole('button',{name:'SQL 布局：分屏',exact:true}).click();
 await page.getByRole('menuitemcheckbox',{name:'专注编辑器',exact:true}).or(page.getByRole('menuitem',{name:'专注编辑器',exact:true})).click();
 assert.equal(await page.locator('.dbx-console-main').getAttribute('data-focus'),'editor');
 await page.getByRole('button',{name:'SQL 布局：编辑',exact:true}).click();
 await page.getByText('编辑与结果分屏',{exact:true}).click();
 assert.equal(await page.locator('.dbx-console-main').getAttribute('data-focus'),'split');record('紧凑布局菜单连接真实分屏操作');
 await page.getByRole('button',{name:'更多数据库操作',exact:true}).click();
 await page.getByText('执行历史',{exact:true}).click();await page.getByRole('button',{name:'关闭历史',exact:true}).waitFor();
 await page.getByRole('button',{name:'更多数据库操作',exact:true}).click();await page.getByText('收起执行历史',{exact:true}).click();
 await page.getByRole('button',{name:'更多数据库操作',exact:true}).click();await page.getByText('SQL 片段',{exact:true}).click();
 await page.getByRole('button',{name:'更多数据库操作',exact:true}).click();await page.getByText('收起 SQL 片段',{exact:true}).click();record('历史与片段从更多菜单可打开和关闭');
 await state('running');await page.getByRole('button',{name:'停止',exact:true}).waitFor();await shot('02-执行中-可停止');
 await page.getByRole('button',{name:'停止',exact:true}).click();await toolbar.locator('.dbx-run-action:enabled').waitFor();record('执行演示使用真实运行反馈且可停止');
 await state('pending');await page.getByText(/已写回.*行，待提交/).waitFor();
 const commit=page.getByRole('button',{name:'提交当前会话',exact:true});await commit.waitFor();
 assert(await commit.isEnabled(),'待提交演示必须等待查询结束后再展示');
 await page.locator('[role=grid]:visible').first().waitFor();await shot('03-待提交-事务处理条');
 await page.getByRole('button',{name:'提交当前会话',exact:true}).click();await page.locator('.dbx-console>.dbx-txbar').waitFor({state:'hidden'});record('待提交事务保留处理条，提交后自动收起');
 await page.getByRole('button',{name:/^连接只读：关闭/}).click();await page.getByRole('button',{name:/^连接只读：开启/}).waitFor();
 await page.getByRole('button',{name:'当前真实 UI',exact:true}).click();assert((await toolbar.locator('.dbx-connection-readonly').innerText()).includes('连接只读：开启'));
 await page.getByRole('button',{name:'优化方案',exact:true}).click();assert((await toolbar.locator('.dbx-connection-readonly').innerText()).includes('只读开启'));
 await page.getByRole('button',{name:/^连接只读：开启/}).click();record('只读状态切换及方案对比不会恢复陈旧文案');
 await state('normal');await toolbar.locator('.dbx-run-action:enabled').waitFor();await page.locator('[role=grid]:visible').first().waitFor();
 await page.getByLabel('通知',{exact:true}).getByRole('button',{name:'关闭',exact:true}).evaluateAll(buttons=>buttons.forEach(button=>button.click()));
 for(const size of [{width:1920,height:1080},{width:1536,height:864},{width:1280,height:720},{width:1366,height:768},{width:1093,height:614},{width:911,height:512}]){
  await page.setViewportSize(size);
  for(const density of ['compact','standard','comfortable']){
   await page.getByLabel('界面密度',{exact:true}).selectOption(density);
   const result=await measure(size.width+' '+density);
   const control=Number.parseFloat(result.controlHeight);
   assert(result.height<=control*2+24,'窄面板工具栏超过两行');
   if(size.width>=1280)assert(result.height<=control+12,'宽窗口应保持一行');
  }
  await page.getByLabel('界面密度',{exact:true}).selectOption('standard');
  if(size.width===1366||size.width===911)await shot('04-标准密度-'+size.width);
 }record('6种有效视口、3档密度无溢出，宽窗口一行、窄窗口最多两行');
 await page.goto(base+'/ui-quality-design.html?scene=db&longNames=1&env=prod&theme=dark&appearance=glass',{waitUntil:'domcontentloaded'});
 await page.getByLabel('SQL 状态演示',{exact:true}).waitFor();await toolbar.locator('.dbx-run-action:enabled').waitFor();
 await page.evaluate(()=>document.fonts.ready);await measure('911 深色玻璃 生产 长名称');
 assert.equal(await toolbar.locator('.dbx-context-env').innerText(),'生产');
 await shot('05-窄窗口-深色玻璃-生产长名称');
 await page.setViewportSize({width:1366,height:768});await measure('1366 深色玻璃 生产 长名称');await shot('06-1366-深色玻璃-生产长名称');
 record('长连接与Schema名称保留完整提示，生产环境仍可见');
 assert.deepEqual(errors,[]);record('无页面运行异常');
}catch(error){await shot('失败现场');throw error;}
finally{await writeFile(new URL('验收结果.json',target),JSON.stringify({checks,measurements,errors},null,2));await browser.close();}
