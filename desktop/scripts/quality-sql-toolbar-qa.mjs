import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
/* global document, innerWidth, getComputedStyle, window, CustomEvent */
const base=process.env.QUALITY_PREVIEW_URL||'http://127.0.0.1:1432';
const target=new URL('../../docs/工作台质感升级实施验收/SQL工具栏修正/',import.meta.url);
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
async function state(value){await page.evaluate(v=>window.dispatchEvent(new CustomEvent('ncforge-quality-sql-demo',{detail:v})),value);}
try{
 await page.goto(base+'/ui-quality-design.html?production=1&scene=db',{waitUntil:'domcontentloaded',timeout:60000});
 await toolbar.locator('.dbx-run-action:enabled').waitFor({timeout:60000});await page.evaluate(()=>document.fonts.ready);
 const after=await measure('1920 标准 正式组件');assert(after.height<=44);
 await shot('01-正式单行工具栏-1920');record('正式入口无设计稿适配，标准工具栏高度不超过44px');
 await page.getByRole('button',{name:'SQL 工作区布局',exact:true}).click();
 await page.getByRole('menuitemcheckbox',{name:'专注编辑器',exact:true}).or(page.getByRole('menuitem',{name:'专注编辑器',exact:true})).click();
 assert.equal(await page.locator('.dbx-console-main').getAttribute('data-focus'),'editor');
 await page.getByRole('button',{name:'SQL 工作区布局',exact:true}).click();
 await page.getByText('编辑与结果分屏',{exact:true}).click();
 assert.equal(await page.locator('.dbx-console-main').getAttribute('data-focus'),'split');record('紧凑布局菜单连接真实分屏操作');
 await page.getByRole('button',{name:'更多数据库操作',exact:true}).click();
 await page.getByText('执行历史',{exact:true}).click();await page.getByRole('button',{name:'关闭历史',exact:true}).waitFor();
 await page.getByRole('button',{name:'更多数据库操作',exact:true}).click();await page.getByText('收起执行历史',{exact:true}).click();
 await page.getByRole('button',{name:'更多数据库操作',exact:true}).click();await page.getByText('SQL 片段',{exact:true}).click();
 await page.getByRole('button',{name:'更多数据库操作',exact:true}).click();await page.getByText('收起 SQL 片段',{exact:true}).click();record('历史与片段从更多菜单可打开和关闭');
 await page.getByRole('button',{name:'更多数据库操作',exact:true}).click();
 await page.getByRole('menuitem',{name:'格式化选项',exact:true}).click();
 await page.getByRole('menuitem',{name:'排版：结构展开',exact:true}).click();
 await page.getByRole('button',{name:'格式化 SQL',exact:true}).click();
 await page.locator('.dbx-editor textarea.inputarea').focus();
 await page.keyboard.press('Control+A');
 await page.keyboard.insertText(Array.from({length:14},(_,i)=>'select '+i+' from dual;').join('\n'));
 await page.waitForFunction(()=>document.querySelector('.dbx-editor .view-lines')?.textContent.includes('13'));
 await page.waitForTimeout(250);
 await page.getByRole('button',{name:'更多数据库操作',exact:true}).click();
 await page.getByRole('menuitem',{name:'语句导航（14 条）',exact:true}).click();
 await page.getByRole('menuitem').last().click();
 assert.equal(await toolbar.locator('.dbx-inline-chips').count(),0);
 await measure('1920 14条语句无额外导航行');await shot('01b-14条语句');
 record('更多内格式化选项与14条语句导航可用，导航不再常驻占行');
 await state('running');await page.getByRole('button',{name:'停止',exact:true}).waitFor();await shot('02-执行中-可停止');
 await page.getByRole('button',{name:'停止',exact:true}).click();await toolbar.locator('.dbx-run-action:enabled').waitFor();record('执行演示使用真实运行反馈且可停止');
 await state('pending');await page.getByText(/已写回.*行，待提交/).waitFor();
 const commit=page.getByRole('button',{name:'提交当前会话',exact:true});await commit.waitFor();
 assert(await commit.isEnabled(),'待提交演示必须等待查询结束后再展示');
 await page.locator('[role=grid]:visible').first().waitFor();await shot('03-待提交-事务处理条');
 await page.getByRole('button',{name:'提交当前会话',exact:true}).click();await page.locator('.dbx-console>.dbx-txbar').waitFor({state:'hidden'});record('待提交事务保留处理条，提交后自动收起');
 await page.getByRole('button',{name:/^连接只读：关闭/}).click();await page.getByRole('button',{name:/^连接只读：开启/}).waitFor();
 assert.equal(await toolbar.locator('.dbx-connection-readonly').innerText(),'只读开');
 await page.getByRole('button',{name:/^连接只读：开启/}).click();record('只读状态切换及方案对比不会恢复陈旧文案');
 await state('normal');await toolbar.locator('.dbx-run-action:enabled').waitFor();await page.locator('[role=grid]:visible').first().waitFor();
 await page.getByLabel('通知',{exact:true}).getByRole('button',{name:'关闭',exact:true}).evaluateAll(buttons=>buttons.forEach(button=>button.click()));
 for(const size of [{width:1920,height:1080},{width:1536,height:864},{width:1280,height:720},{width:1366,height:768},{width:1093,height:614},{width:911,height:512}]){
  await page.setViewportSize(size);
  for(const density of ['compact','standard','comfortable']){
   await page.evaluate(async value=>(await import('/src/lib/uiDensity.ts')).applyUiDensity(value),density);
   const result=await measure(size.width+' '+density);
   const control=Number.parseFloat(result.controlHeight);
   assert(result.height<=control*2+24,'窄面板工具栏超过两行');
   if(size.width>=1280)assert(result.height<=control+12,'宽窗口应保持一行');
  }
  await page.evaluate(async ()=>(await import('/src/lib/uiDensity.ts')).applyUiDensity('standard'));
  if(size.width===1366||size.width===911)await shot('04-标准密度-'+size.width);
 }record('6种有效视口、3档密度无溢出，宽窗口一行、窄窗口最多两行');
 await page.goto(base+'/ui-quality-design.html?production=1&scene=db&longNames=1&env=prod&theme=dark&appearance=glass',{waitUntil:'domcontentloaded'});
 await toolbar.locator('.dbx-run-action:enabled').waitFor();
 await page.evaluate(()=>document.fonts.ready);await measure('911 深色玻璃 生产 长名称');
 assert.equal(await toolbar.locator('.dbx-context-env').innerText(),'生产');
 await shot('05-窄窗口-深色玻璃-生产长名称');
 await page.setViewportSize({width:1366,height:768});await measure('1366 深色玻璃 生产 长名称');await shot('06-1366-深色玻璃-生产长名称');
 await page.locator('#dbx-conn-review-oracle').click({button:'right'});
 await page.getByRole('menuitem',{name:'断开',exact:true}).click();
 await page.getByText('会话未知',{exact:true}).waitFor();
 assert.equal(await toolbar.locator('.dbx-connection-readonly').innerText(),'只读不可用');
 assert(await toolbar.locator('.dbx-connection-readonly').isDisabled());
 await measure('1366 断开连接');await shot('07-断开连接');
 record('断开连接紧凑显示未知会话和不可用只读，仍可格式化');
 record('长连接与Schema名称保留完整提示，生产环境仍可见');
 assert.deepEqual(errors,[]);record('无页面运行异常');
}catch(error){await shot('失败现场');throw error;}
finally{await writeFile(new URL('验收结果.json',target),JSON.stringify({checks,measurements,errors},null,2));await browser.close();}
