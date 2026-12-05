import { createRequire } from 'node:module';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../../desktop/package.json', import.meta.url));
const { chromium } = require('playwright');
const out = fileURLToPath(new URL('./', import.meta.url));
const browser = await chromium.launch({headless:true});
const page = await browser.newPage({ viewport:{width:1440,height:900}, reducedMotion:'reduce' });
page.setDefaultTimeout(10000); page.setDefaultNavigationTimeout(45000);
const results=[], errors=[];
page.on('pageerror', e=>errors.push(e.message));
const save=()=>writeFile(out+'probes.json',JSON.stringify({results,errors},null,2));
const mode=async (theme,material)=>{
  await page.evaluate(async ({theme,material})=>{(await import('/src/lib/theme.ts')).applyTheme(theme);(await import('/src/lib/appearance.ts')).applyAppearance(material);},{theme,material});
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
};
const styles=async selector=>page.locator(selector).first().evaluate(e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return {color:s.color,background:s.backgroundColor,blur:s.backdropFilter,border:s.borderColor,shadow:s.boxShadow,outline:s.outline,width:r.width,height:r.height,top:r.top,left:r.left}});
async function capture(name,selector,screenshot=true){
  for(const theme of ['light','dark'])for(const material of ['classic','glass']){
    await mode(theme,material);
    results.push({name,theme,material,styles:await styles(selector)});
    if(screenshot)await page.screenshot({path:out+name+'-'+theme+'-'+material+'.png',animations:'disabled'});
  }
  await save();console.log('PROBE',name);
}
try{
  await page.goto('http://127.0.0.1:1437/db-workbench-review.html?view=table',{waitUntil:'domcontentloaded'});
  await page.locator('[role=grid]').first().waitFor({timeout:45000});
  await capture('db','.dbx-grid');
  await page.evaluate(async()=>{(await import('/src/lib/dbStore.ts')).openConnDialog(null)});
  await page.locator('.dbx-conn-dialog').waitFor();
  await capture('connection-overlay','.ui-overlay');
  await page.evaluate(async()=>{(await import('/src/lib/dbStore.ts')).closeConnDialog()});
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('ncforge-navigate',{detail:'settings'})));
  await page.locator('.wb-settings-body .info-trigger').first().waitFor();
  await page.locator('.info-trigger').first().click();
  await page.locator('.ui-info-popover').waitFor();
  await capture('info-popover','.ui-info-popover');
  await page.keyboard.press('Escape');
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('ncforge-navigate',{detail:'services'})));
  await page.locator('.sc-panel').waitFor({timeout:20000});
  await capture('service','.sc-panel');
  await page.keyboard.press('Escape');
  await page.evaluate(async()=>{(await import('/src/components/ui/toast.tsx')).toast.error('主题适配审计：错误详情示例',{key:'theme-audit',raw:'Audit fixture only'});});
  await page.locator('.toast').first().waitFor();
  await capture('toast','.toast');
  await page.evaluate(async()=>{(await import('/src/components/ui/toast.tsx')).toast.dismiss('theme-audit');});
  await page.keyboard.press('Control+Shift+r');
  await page.locator('.qp').waitFor();
  await capture('palette','.qp');
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-transparency',value:'reduce'},{name:'prefers-reduced-motion',value:'reduce'}]});
  await mode('dark','glass');
  results.push({name:'reduced-transparency',supported:await page.evaluate(()=>matchMedia('(prefers-reduced-transparency: reduce)').matches),palette:await styles('.qp')});
  await page.screenshot({path:out+'reduced-transparency-dark-glass.png'});
  await page.emulateMedia({forcedColors:'active',reducedMotion:'reduce'});
  results.push({name:'forced-colors',palette:await styles('.qp')});
  await page.screenshot({path:out+'forced-colors-dark-glass.png'});
}finally{await save();await browser.close();}
