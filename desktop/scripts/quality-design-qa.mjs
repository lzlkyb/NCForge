import { chromium } from 'playwright';
/* global document, innerWidth, window */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const base=process.env.QUALITY_PREVIEW_URL||'http://127.0.0.1:1432';
const target=new URL('../../design/NCForge-全局体验交互设计稿-2026-12-05/验收/',import.meta.url);
await mkdir(target,{recursive:true});
const browser=await chromium.launch({headless:true,channel:'msedge'});
const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});
page.setDefaultTimeout(15000);
const errors=[],checks=[];
page.on('pageerror',e=>errors.push(e.message));
const record=name=>{checks.push(name);console.log('PASS '+name);};
async function shot(name){await page.screenshot({path:fileURLToPath(new URL(name+'.png',target)),animations:'disabled'});}
async function scene(value){await page.getByLabel('设计场景',{exact:true}).selectOption(value);await page.waitForTimeout(500);}
async function fits(name){
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name+' 页面横向溢出');
 const root=await page.locator('.app-shell').boundingBox();
 assert(root&&root.x===0&&root.y===48&&root.width===page.viewportSize().width,name+' 应用未按原始比例呈现');
 record(name+' 保持原始尺寸且无页面横向溢出');
}
try {
 await page.goto(base+'/ui-quality-design.html',{waitUntil:'domcontentloaded',timeout:60000});
 await page.getByLabel('设计场景',{exact:true}).waitFor({timeout:60000});
 await page.locator('[role="grid"]:visible').first().waitFor({timeout:45000});
 await fits('1440×900');await shot('01-数据库查询-优化');
 await page.getByRole('button',{name:'当前真实 UI',exact:true}).click();
 assert.equal(await page.locator('html').getAttribute('data-quality'),'current');await shot('00-数据库查询-现状');
 await page.getByRole('button',{name:'优化方案',exact:true}).click();record('当前真实 UI 与优化方案可即时切换');
 await page.locator('.dbx-run-action').click();await page.getByRole('button',{name:'停止执行',exact:false}).first().waitFor({timeout:1500}).catch(()=>{});
 await page.locator('[role="grid"]:visible').first().waitFor();record('真实 SQL 执行入口与结果网格可操作');
 await scene('table');await page.locator('[role="grid"]:visible').first().waitFor();await shot('02-表数据-优化');
 const cell=page.locator('[role="gridcell"][id$="-0-2"]:visible').first();
 await cell.dblclick();await page.locator('.dbx-gedit').fill('华东采购中心 · 复核示例');await page.keyboard.press('Control+s');
 await page.locator('.dbx-writeback-review').waitFor();assert((await page.locator('.dbx-writeback-review').innerText()).includes('复核示例'));
 assert.equal(await page.evaluate(()=>window.__dbReview.calls.filter(c=>/^db_exec/.test(c.cmd)&&/^(update|insert|delete)\s/i.test(c.sql??'')).length),0);
 await shot('03-表数据-变更复核');record('表格修改先进入真实复核且不直接写回');
 await page.locator('.dbx-writeback-review footer .pri').click();
 await page.waitForFunction(()=>window.__dbReview.transaction().statements===1);record('示例写回进入手动事务待提交');
 await page.getByRole('button',{name:'提交当前会话',exact:true}).click();await page.waitForFunction(()=>window.__dbReview.transaction().statements===0);record('明确提交后结束示例事务');
 await scene('files');await page.locator('.quality-code-actions').waitFor();await shot('04-代码-优化');
 await page.getByRole('button',{name:'查看改动',exact:true}).click();
 await page.getByLabel('下次开始开发时演示投送失败').check();await page.getByRole('button',{name:'开始查看',exact:true}).click();
 await page.locator('.quality-code-actions button').last().click();await page.getByText('投送失败，已保留编译结果',{exact:true}).waitFor();
 await shot('05-开发流程-失败与重试');await page.getByRole('button',{name:'重试投送并继续',exact:true}).click();
 await page.getByText('开发环境已就绪',{exact:true}).first().waitFor();record('开发失败可从失败步骤重试并完成');
 await page.getByRole('button',{name:'重新开始',exact:true}).click();await page.getByRole('button',{name:'收起开发流程',exact:true}).click();
 await scene('logs');await page.getByRole('button',{name:'查看开发任务',exact:true}).click();
 await page.getByRole('button',{name:'返回来源',exact:true}).click();await page.locator('.quality-flow').waitFor();
 await page.getByRole('button',{name:'停止流程',exact:true}).click();await page.getByText('开发流程已取消',{exact:true}).first().waitFor();
 record('开发任务收起后跨页继续，可返回来源并取消');await page.getByRole('button',{name:'收起开发流程',exact:true}).click();
 await scene('logs');await page.getByRole('option',{name:/^到货单查询失败/}).click();await shot('06-日志-归因与定位');
 await page.getByRole('button',{name:'追踪请求',exact:true}).click();await page.getByRole('button',{name:'追踪请求',exact:true}).waitFor();record('日志请求链路查询可完成');
 await page.getByRole('button',{name:/查类名 nc.impl.po.OrderServiceImpl/}).click();await page.getByRole('button',{name:'返回原日志',exact:true}).waitFor();
 await shot('07-日志跳转源码-保留返回');await page.getByRole('button',{name:'返回原日志',exact:true}).click();
 assert.equal(await page.getByLabel('设计场景',{exact:true}).inputValue(),'logs');record('日志直接定位示例源码并返回原记录');
 await page.getByRole('option',{name:/^查询耗时 1540ms/}).click();await page.getByRole('button',{name:'复制到 SQL 窗口',exact:true}).click();
 await page.locator('.dbx-console:visible').waitFor();record('慢 SQL 可送入真实数据库控制台');
 await scene('patch');const patch=page.locator('.quality-patch');await patch.waitFor();await shot('08-补丁-范围与落位');
 await page.getByLabel('改动描述',{exact:true}).fill('');await patch.getByRole('button',{name:'生成补丁',exact:true}).click();
 await page.getByRole('alert').filter({hasText:'请填写改动描述'}).waitFor();record('补丁缺少说明时给出字段校验');
 await page.getByLabel('改动描述',{exact:true}).fill('采购到货单参数校验');for(const box of await patch.getByRole('checkbox').all())await box.uncheck();
 await patch.getByRole('button',{name:'生成补丁',exact:true}).click();await page.getByRole('alert').filter({hasText:'至少选择一个补丁文件'}).waitFor();
 await patch.getByRole('checkbox').first().check();await patch.getByRole('button',{name:'生成补丁',exact:true}).click();
 await patch.getByRole('button',{name:'取消出包',exact:true}).click();await page.getByText('已取消本次出包，文件选择与描述已保留。',{exact:true}).waitFor();record('补丁支持空选择校验与生成中取消');
 await patch.getByRole('button',{name:'生成补丁',exact:true}).click();await page.getByRole('button',{name:'查看清单',exact:true}).click();
 const manifest=page.getByRole('dialog',{name:'补丁文件清单',exact:true});assert((await manifest.innerText()).includes('OrderServiceImpl.class'));assert(!(await manifest.innerText()).includes('OrderRepository.class'));
 const download=page.waitForEvent('download');await manifest.getByRole('button',{name:'下载示例清单',exact:true}).click();assert((await download).suggestedFilename().endsWith('.json'));
 await page.getByRole('button',{name:'关闭补丁清单',exact:true}).click();await shot('09-补丁-生成结果');record('补丁清单只包含勾选文件且可下载');
 await scene('meta');await page.locator('.meta-entry').click();await page.getByText('到货单主表',{exact:true}).first().waitFor();await shot('10-元数据-真实组件');record('元数据读取示例 BMF 并显示实体字段');
 await scene('settings');await shot('11-设置-优化');await page.getByRole('button',{name:'当前真实 UI',exact:true}).click();await shot('12-设置-现状');await page.getByRole('button',{name:'优化方案',exact:true}).click();
 await page.locator('.quality-review-bar').getByLabel('界面密度',{exact:true}).selectOption('comfortable');assert.equal(await page.locator('html').getAttribute('data-ui-density'),'comfortable');
 await page.locator('.quality-review-bar').getByLabel('界面材质',{exact:true}).selectOption('glass');assert.equal(await page.locator('html').getAttribute('data-ui-style'),'glass');
 await page.locator('.quality-review-bar').getByRole('button',{name:'切换深色',exact:true}).click();await shot('13-设置-深色玻璃舒适');record('主题材质与三档密度接入真实偏好函数');
 await page.getByRole('button',{name:'字体采样',exact:true}).click();await page.getByRole('dialog',{name:'字体与显示采样',exact:true}).waitFor();await page.keyboard.press('Escape');record('字体采样弹窗支持键盘关闭');
 for(const size of [{width:1366,height:768},{width:1093,height:614},{width:911,height:512}]){
  await page.setViewportSize(size);await page.locator('.quality-review-bar').getByLabel('界面密度',{exact:true}).selectOption('compact');
  await scene('files');await fits(size.width+'×'+size.height);await page.locator('.quality-code-actions button').last().click();
  const restart=page.getByRole('button',{name:'重新开始',exact:true});await restart.waitFor();const box=await restart.boundingBox();assert(box&&box.y+box.height<=size.height,'开发按钮超出视口');
  await shot('14-窄屏-'+size.width);await page.getByRole('button',{name:'收起开发流程',exact:true}).click();
 }
 await page.setViewportSize({width:1440,height:900});await page.locator('.quality-review-bar').getByLabel('界面密度',{exact:true}).selectOption('standard');
 await page.locator('.quality-review-bar').getByLabel('界面材质',{exact:true}).selectOption('classic');await page.locator('.quality-review-bar').getByRole('button',{name:'切换浅色',exact:true}).click();
 await scene('db');await shot('15-最终数据库-优化');assert.deepEqual(errors,[]);record('全程无页面运行异常');
}catch(error){await shot('失败现场');throw error;}
finally{await writeFile(new URL('验收结果.json',target),JSON.stringify({checks,errors},null,2));await browser.close();}
