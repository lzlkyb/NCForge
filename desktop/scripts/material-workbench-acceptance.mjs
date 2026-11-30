// Exercise packaged frontend assets under the application's CSP, with memory-only IPC.
/* global window, document, localStorage, getComputedStyle, innerWidth, CustomEvent, matchMedia, requestAnimationFrame */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const dist = new URL(process.env.NCFORGE_QA_DIST || '../dist/', import.meta.url);
const artifacts = new URL(process.env.NCFORGE_QA_TEMP === '1' ? '../../target/material-workbench-acceptance/' : '../../docs/工作台材质升级验收-2026-11-13/', import.meta.url);
const html = await readFile(new URL('index.html', dist), 'utf8');
const entry = html.match(/<script type="module"[^>]*src="([^"]+)"[^>]*><\/script>/)?.[1];
assert.ok(entry, 'Build the frontend before acceptance');
const existing = await readFile(new URL('db-workbench-acceptance.test.mjs', import.meta.url), 'utf8');
const raw = existing.match(/const bootstrap=`([\s\S]*?)`;/)?.[1];
assert.ok(raw, 'The existing database fixture must be available');
const mocks = await readFile(new URL('../node_modules/@tauri-apps/api/mocks.js', import.meta.url));
const config = JSON.parse(await readFile(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
const nonce = 'material-workbench-acceptance';
const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => "'sha256-" + createHash('sha256').update(match[1]).digest('base64') + "'");
const csp = config.app.security.csp.replace(/script-src ([^;]+)/, (_, value) => `script-src ${value} ${hashes.join(' ')}`).replace(/style-src ([^;]+)/, (_, value) => `style-src ${value} 'nonce-${nonce}'`);
const bootstrap = raw
  .replace('/node_modules/@tauri-apps/api/mocks.js', '/__tauri_mocks.js')
  .replace('mockIPC((cmd,args)=>{', `const sep=String.fromCharCode(92),fixtureRoot=['D:','material-workspace'].join(sep),fixtureFile=[fixtureRoot,'Demo.java'].join(sep);
localStorage.setItem('ncforge-open-tabs',JSON.stringify({[fixtureRoot.toLowerCase()]:{tabs:[fixtureFile],activePath:fixtureFile,splitPath:null}}));
mockIPC((cmd,args)=>{
 if(cmd==='get_workspace')return fixtureRoot;
 if(cmd==='tree_projects')return [{name:'material-workspace',root:fixtureRoot,origin:'primary',depth:0,exported:true,classDirs:[],disabled:false,hasClasspath:true}];
 if(cmd==='fs_list_dir')return [{name:'Demo.java',isDir:false,size:120}];
 if(cmd==='fs_read_file')return {text:'package demo;'+String.fromCharCode(10)+'public class Demo {'+String.fromCharCode(10)+'    public String name() { return "NCForge"; }'+String.fromCharCode(10)+'}',encoding:'UTF-8',hasBom:false,eol:'LF',lossless:true,size:120,mtimeMs:1};
 if(cmd==='search_list_files')return {files:['Demo.java'],truncated:false};
 if(cmd==='nc_home_probe')return {root:null};
 if(cmd==='storage_usage')return {categories:Object.fromEntries(['temporary','cache','components','local'].map(key=>[key,{bytes:0,incomplete:false}])),freeBytes:1000,totalBytes:2000,sampledAt:Date.now(),languageBusy:false};
 if(cmd==='storage_preview')return {id:1,incomplete:false,entries:[]};
 if(cmd==='fs_encoding_marks'||cmd==='req_list'||cmd==='req_archive_list')return [];
 if(cmd==='req_state'||cmd==='req_prune')return {reqs:[],current:null,files:[],journal:{dir:null,found:false,lastAtMs:0,more:false}};
 if(cmd==='server_status'||cmd==='client_status')return {state:'stopped',runId:null,pid:null,startedAtMs:null,uptimeMs:null,port:80,host:'localhost',serverReachable:false,portAddress:'127.0.0.1',portFromConfig:false,portConfigPath:'prop.xml',portOwner:null,portOwnedBySelf:false,logPath:'server.log',logSize:0,java:null,classpathEntries:0,mainClass:'nc.starter.test.JStarter',commandLine:'',exitCode:null,reason:null,projectRoot:fixtureRoot,ncHome:null,heapMb:4096,defaultHeapMb:4096,debugPort:null};
 if(cmd==='server_log'||cmd==='client_log')return {text:'',offset:0};
 if(cmd==='service_log_tail'||cmd==='service_log_read')return {text:'',startOffset:0,offset:0,fileId:'material-log',size:0,eof:true,reset:false,truncated:false,lineOffsets:[]};
 if(cmd==='svn_info')return {root:fixtureRoot,url:'https://example.invalid/svn/material-workspace',revision:74,host:'example.invalid',user:'fixture',hasPassword:false,credentialSource:'none',bridgeAlive:true};
 if(cmd==='svn_status')return {changes:{groups:[],shown:0,total:0,ignored:0},scanned:1,generatedAtMs:Date.now(),hasConflict:false,reviewed:[],incremental:false,modulesScanned:1,epoch:1};
 if(cmd==='nc_log_sources')return {home:fixtureRoot,configPath:'logger-config.properties',fromConfig:true,serverDir:'server',loggers:[{name:'warningsql',level:'WARN',files:[],newestMs:0,totalSize:0}],logsRoot:fixtureRoot};
 if(cmd==='nc_log_query')return {entries:[{logger:'warningsql',file:'warningsql.log',lineNo:12,ts:'2026-11-13 20:00:00',callId:null,thread:'main',userId:null,remoteCall:null,level:'WARN',msg:'select * from TEST_TABLE',stack:[],stackTruncated:false,costMs:1500,rowCount:3,verdict:{rule:'slow-sql',severity:'slow',title:'查询耗时 1500ms',cause:'示例查询',action:'检查执行计划',jump:null}}],scannedFiles:['warningsql.log'],recordsScanned:1,truncatedFiles:0,stoppedEarly:false,elapsedMs:2,slowThresholdMs:1000};`)
  .replace('workspace_root:null', 'workspace_root:fixtureRoot')
  .replace("hasPassword:true};", "hasPassword:true,color:'blue'};")
  .replace("const conn={", `columns[0].keys=[{kind:'P',name:'PK_TEST',position:2,count:2},{kind:'R',name:'FK_TEST',position:1,count:1,
    targetOwner:'NC_TEST',targetTable:'TEST_PARENT',targetColumn:'ID'}];
  columns[1].pk=true;
  columns[1].keys=[{kind:'P',name:'PK_TEST',position:1,count:2}];
  columns[2].keys=[{kind:'U',name:'UK_TEST_NAME',position:1,count:1}];
  const conn={`)
  .replace("mockWindows('main');", "mockWindows('main');window.materialViolations=[];document.addEventListener('securitypolicyviolation',e=>window.materialViolations.push(e.effectiveDirective));")
  .replace("if(cmd==='get_autostart')", "if(cmd==='bmf_index_scan')return {entries:[],elapsedMs:0,cached:0,warnings:[]};if(cmd==='db_slot_acquire')return {slot:'material-slot',tx:tx()};if(cmd==='get_autostart')")
  .replace("if(cmd==='db_exec_bound')", "if(['db_exec','db_exec_result','db_exec_bound'].includes(cmd))")
  .replace("columns,rows:[[1,'A','甲'],[2,'B','乙'],[3,'C','丙']]", `columns:columns.concat([
    {name:'DETAIL_JSON',type:'CLOB',nullable:true},
    {name:'AMOUNT',type:'NUMBER',nullable:true},
    ...Array.from({length:12},(_,i)=>({name:'BUSINESS_FIELD_'+(i+1),type:'VARCHAR2',nullable:true}))
  ]),rows:[
    [1,'A','库存核对',JSON.stringify({摘要:'主数据同步校验'.repeat(56),状态:'完成'}),1200.25,...Array.from({length:12},(_,i)=>'物料 '+(i+1))],
    [2,'B','付款计划',null,0],
    [3,'C','凭证入账','',null]
  ].map(row=>[...row,...Array.from({length:17-row.length},()=>null)])`)
  .replace("ms:10,tx:tx()", "ms:10,output:[],tx:tx()")
  .replace("throw Error('DB acceptance IPC not configured: '+cmd);", 'return null;')
  .replace("{kind:'table',id:'acceptance-table',connId:'c',table:'TEST_TABLE',sub:'data'}", "{kind:'sql',id:'acceptance-table',connId:'c',title:'SQL 1',sql:'select * from TEST_TABLE;'+String.fromCharCode(10)+'select * from TEST_TABLE;',maxRows:500,timeoutSec:60}")
  .replace("const appearance=await import('/src/lib/appearance.ts');appearance.applyAppearance('glass');", "localStorage.setItem('ncforge-db-result-height','310');")
  .replace('/src/main.tsx', entry);
assert.ok(!bootstrap.includes('/src/'), 'Acceptance cannot fall back to development modules');
await mkdir(artifacts, { recursive: true });
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/') {
      res.setHeader('Content-Type', 'text/html'); res.setHeader('Content-Security-Policy', csp);
      res.end(html.replace(/<style>/g, `<style nonce="${nonce}">`).replace(/<script type="module"[^>]*src="[^"]+"[^>]*><\/script>/, '<script type="module" src="/__fixture.js"></script>'));
    } else if (path === '/__fixture.js' || path === '/__tauri_mocks.js') {
      res.setHeader('Content-Type', 'text/javascript'); res.end(path === '/__fixture.js' ? bootstrap : mocks);
    } else if (/^\/(assets|fonts)\/[\w/.-]+$/.test(path) || path === '/icon.png') {
      res.setHeader('Content-Type', path.endsWith('.css') ? 'text/css' : path.endsWith('.js') ? 'text/javascript' : path.endsWith('.woff2') ? 'font/woff2' : 'application/octet-stream');
      res.end(await readFile(new URL(path.slice(1), dist)));
    } else { res.writeHead(404); res.end(); }
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser, page;
const errors = [], passed = [], measurements = [];
const check = (condition, label) => { assert.ok(condition, label); passed.push(label); };
const shot = name => page.screenshot({ path: fileURLToPath(new URL(name + '.png', artifacts)), animations: 'disabled' });
const navigate = name => page.locator('.app-side').getByRole('button', { name: new RegExp('^' + name) }).click();
const hasFill = (locator, token) => locator.evaluate((el, expected) => {
  const probe = document.createElement('span');
  probe.style.backgroundColor = expected;
  el.parentElement.append(probe);
  const fill = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return getComputedStyle(el).backgroundColor === fill;
}, token);
try {
  browser = await chromium.launch({ headless: true, channel: 'msedge' });
  for (const theme of ['light', 'dark']) for (const material of ['classic', 'glass']) {
    const label = theme + '-' + material;
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce',
      deviceScaleFactor: label === 'dark-glass' ? 1.5 : 1 });
    await context.addInitScript(({theme, material}) => {
      localStorage.setItem('theme', theme); localStorage.setItem('ncforge.ui-style', material); localStorage.setItem('ncforge.ui-density', 'standard'); localStorage.setItem('ncforge-rail-expanded', '0');
    }, {theme, material});
    page = await context.newPage(); page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message));
    const holdBundle = route => route.abort();
    await page.route('**/__fixture.js', holdBundle);
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    check(await page.locator('.boot').evaluate((boot, { theme, material }) => {
      const root = document.documentElement;
      return root.classList.contains('dark') === (theme === 'dark') &&
        (root.dataset.bootMaterial === 'glass') === (material === 'glass') &&
        getComputedStyle(boot).backgroundImage.includes('gradient') === (material === 'glass');
    }, { theme, material }), `${label} boot skeleton restores material before the bundle loads`);
    await page.unroute('**/__fixture.js', holdBundle);
    await page.reload({ waitUntil: 'domcontentloaded' });
    assert.equal(config.app.windows.find(window => window.label === 'main').decorations, false);
    check(await page.locator('.app-topbar').evaluate(header => {
      const brand = header.querySelector('.app-brand');
      const search = header.querySelector('.wb-global-search');
      const searchSlot = header.querySelector('.wb-header-search-slot');
      const controls = [...header.querySelectorAll('.wb-window-button')];
      return brand?.hasAttribute('data-tauri-drag-region') &&
        searchSlot?.hasAttribute('data-tauri-drag-region') &&
        search?.getAttribute('data-tauri-drag-region') === 'false' &&
        controls.length === 3 &&
        [brand, search, ...controls].every(el => {
          const item = el.getBoundingClientRect();
          const bar = header.getBoundingClientRect();
          return item.height > 0 && item.top >= bar.top && item.bottom <= bar.bottom;
        });
    }), `${label} brand, search and all window controls share one draggable top bar`);
    await navigate('数据库'); await page.locator('#dbx-conn-c').click();
    check(await page.locator('.app-side').getByRole('button', { name: /^数据库/ }).evaluate((el, material) => {
      const style = getComputedStyle(el);
      const marker = getComputedStyle(el, '::before');
      const indicator = el.closest('.app-side').querySelector('.ui-selection-rail');
      const fill = style.backgroundColor === 'rgba(0, 0, 0, 0)' && indicator
        ? getComputedStyle(indicator).backgroundColor : style.backgroundColor;
      return style.boxShadow === 'none' && (material === 'glass'
        ? marker.content === '""' && marker.width === '2px' && marker.height === '14px' && fill.endsWith(', 0.64)')
        : marker.content === 'none' && fill.startsWith('rgb('));
    }, material), `${label} current navigation uses the selected rail treatment`);
    const connectionSelection = await page.locator('#dbx-conn-c').evaluate(el => {
      const dot = getComputedStyle(el.querySelector('.dbx-conn-env'), '::before');
      return { shadow: getComputedStyle(el).boxShadow, leading: getComputedStyle(el, '::before').content,
        dot: dot.content, width: dot.width, height: dot.height };
    });
    check(!/-?[1-9]\d*px 0px 0px(?: 0px)? inset/.test(connectionSelection.shadow) &&
      connectionSelection.leading === 'none' && connectionSelection.dot === '""' &&
      connectionSelection.width === connectionSelection.height && parseFloat(connectionSelection.width) > 0,
    `${label} selected connection has no leading stripe and custom color remains a dot: ${JSON.stringify(connectionSelection)}`);
    await page.locator('#dbx-conn-c').click({button:'right'});
    await page.getByText('编辑…',{exact:true}).click();
    const connectionDialog = page.getByRole('dialog',{name:'数据库连接'});
    await connectionDialog.getByRole('button',{name:'高级设置'}).click();
    const transaction = connectionDialog.getByRole('group',{name:'事务'});
    await transaction.getByRole('button',{name:'自动提交'}).click();
    check(await hasFill(transaction.getByRole('button',{name:'自动提交',pressed:true}), 'hsl(var(--selection-bg))'),
      `${label} connection transaction mode uses the shared selection`);
    await page.keyboard.press('Escape');
    await connectionDialog.waitFor({state:'hidden'});
    await page.getByRole('textbox', { name: 'SQL 查询编辑器', exact: true }).focus(); await page.keyboard.press('Control+Enter');
    await page.locator('.dbx-gc:not(.rn)').first().waitFor();
    const sqlEditor = page.locator('.dbx-editor .monaco-editor');
    await sqlEditor.locator('.view-line').first().click();
    await page.keyboard.press('Control+f');
    await page.locator('.find-widget :is(input,textarea):visible').first().fill('select');
    await sqlEditor.locator('.currentFindMatch').first().waitFor();
    await sqlEditor.locator('.findMatch:not(.currentFindMatch)').first().waitFor();
    // Monaco replaces decoration nodes while typing. Sample all three from the live editor in one frame.
    const highlights = await sqlEditor.evaluate(editor => {
      const probe = document.createElement('span');
      probe.style.color = 'hsl(var(--selection-marker))';
      editor.append(probe);
      const marker = getComputedStyle(probe).color;
      probe.remove();
      const current = getComputedStyle(editor.querySelector('.currentFindMatch'));
      const other = getComputedStyle(editor.querySelector('.findMatch:not(.currentFindMatch)'));
      const range = getComputedStyle(editor.querySelector('.rangeHighlight'));
      const channels = color => color.match(/[\d.]+/g).map(Number);
      return { marker: channels(marker), other: channels(other.backgroundColor), current: channels(current.backgroundColor),
        range: channels(range.backgroundColor), outlined: current.borderTopColor === marker && parseFloat(current.borderTopWidth) > 0 };
    });
    const isMarkerTint = fill => highlights.marker.every((channel, index) => Math.abs(channel - fill[index]) <= 1);
    check(isMarkerTint(highlights.other) && highlights.other[3] >= .1 && highlights.other[3] <= .22,
      `${label} SQL find matches share the teal tint`);
    check(highlights.outlined && isMarkerTint(highlights.current) && highlights.current[3] > highlights.other[3],
      `${label} current SQL match has a stronger fill and a teal outline`);
    check(isMarkerTint(highlights.range) && highlights.range[3] > .07 && highlights.range[3] < .15,
      `${label} SQL find reveal uses a quiet teal range highlight: ${JSON.stringify(highlights.range)}`);
    await shot(label + '-SQL查找');
    await page.keyboard.press('Escape');
    await page.getByRole('button', {name:'导出',exact:true}).click();
    const exportDialog = page.getByRole('dialog',{name:'导出查询结果'});
    check(await hasFill(exportDialog.locator('.dbx-transfer-scope-choice[data-selected]'), 'hsl(var(--selection-bg))'), `${label} export scope uses the selected fill`);
    await exportDialog.getByRole('button',{name:'关闭输出窗口'}).click();
    const reading = await page.evaluate(() => {
      const style = selector => getComputedStyle(document.querySelector(selector));
      const surfaces = ['.wb-main', '.dbx-console-body', '.dbx-editor', '.dbx-res', '.dbx-result-head', '.dbx-result-footer'].map(selector => {
        const { backgroundColor, boxShadow } = style(selector);
        return { selector, backgroundColor, boxShadow };
      });
      return { surfaces,
        radius: parseFloat(style('.wb-root').borderTopLeftRadius), innerRadius: parseFloat(style('.wb-main').borderTopLeftRadius), row: document.querySelector('.dbx-gc').getBoundingClientRect().height,
        toolbar: document.querySelector('.dbx-command-header').getBoundingClientRect().height, tabs: document.querySelector('.wb-document-surface .wb-tabs').getBoundingClientRect().height,
        chrome: style('.app-shell').backgroundImage,
        resource: style('.wb-root .wb-tree').backgroundColor,
        layout: style('.wb-layout').backgroundColor,
        topbar: style('.app-topbar').backgroundColor,
        rail: style('.app-side').backgroundColor,
        workspaceShadow: style('.wb-root').boxShadow,
        resourceImage: style('.wb-root .wb-tree').backgroundImage,
        shellBlur: ['.app-shell', '.wb-root .wb-tree', '.wb-main'].some(selector => style(selector).backdropFilter !== 'none'),
        sqlOutline: style('.dbx-sql-overflow').outlineStyle };
    });
    const documentSurfaces = reading.surfaces.filter(surface => surface.selector !== '.dbx-result-head');
    check(documentSurfaces.every(surface => surface.backgroundColor === documentSurfaces[0].backgroundColor), `${label} shared reading surfaces`);
    const glass = material === 'glass';
    check(reading.chrome.includes('gradient') === glass && reading.resourceImage === 'none' &&
      (glass ? reading.resource.endsWith(', 0.38)') && reading.resource === reading.topbar && reading.resource === reading.rail : reading.resource.startsWith('rgb(')) &&
      (reading.layout === 'rgba(0, 0, 0, 0)') === glass &&
      !/ 0px 0px 0px 1px(?:,|$)/.test(reading.workspaceShadow), `${label} shared shell tint and no hard workspace outline`);
    if (glass) {
      check(await hasFill(page.locator('.dbx-runsplit'), 'var(--material-action-fill)') &&
        await hasFill(page.locator('.dbx-run-action.pri'), 'transparent'), `${label} SQL run split button uses one soft surface`);
      check(await hasFill(page.locator('.dbx-doctab[data-active]'), 'hsl(var(--selection-bg))') &&
        await page.locator('.dbx-doctab[data-active]').evaluate(el => getComputedStyle(el).boxShadow === 'none'),
      `${label} active SQL tab has a soft fill and no underline`);
      check(await hasFill(page.locator('.dbx-command-header'), 'hsl(var(--background))') &&
        await hasFill(page.locator('.dbx-result-head'), 'hsl(var(--muted))') &&
        await hasFill(page.locator('.dbx-ghead'), 'hsl(var(--muted))'),
      `${label} database toolbars and sticky grid header use the solid glass palette`);
    }
    check(!reading.shellBlur, `${label} persistent workbench surfaces avoid backdrop blur`);
    check(reading.sqlOutline === 'none', `${label} SQL widget host never outlines the viewport`);
    measurements.push({ theme, material, reading });
    check(reading.surfaces.every(surface => surface.backgroundColor.startsWith('rgb(') && surface.boxShadow === 'none') &&
      reading.radius === 14 && reading.innerRadius === 0, `${label} opaque reading surfaces share one outer perimeter`);
    check(reading.row === 26 && reading.toolbar === 40 && reading.tabs === 36, `${label} workbench density is preserved`);
    const split = page.getByRole('separator', { name: '调整结果区高度', exact: true });
    await page.mouse.move(0, 0); await page.evaluate(() => document.activeElement?.blur());
    check(await split.evaluate(el => {
      const line = getComputedStyle(el, '::before');
      return line.opacity === '0' || line.backgroundColor === 'rgba(0, 0, 0, 0)';
    }), `${label} splitter line is hidden at rest`);
    const before = await page.locator('.dbx-res').boundingBox(); await split.focus(); await page.keyboard.press('ArrowUp');
    check((await page.locator('.dbx-res').boundingBox()).height > before.height, `${label} keyboard result resizing works`);
    await page.keyboard.press('ArrowDown'); await page.evaluate(() => document.activeElement?.blur());
    await page.locator('.dbx-gc:not(.rn)').first().click();
    const keyHeader = page.getByRole('columnheader').filter({ has: page.locator('[data-key-kind="R"]') });
    await keyHeader.waitFor();
    check(await keyHeader.locator('[data-key-kind="P"]').count() === 1 &&
      await page.locator('.dbx-ghead [data-key-kind="U"]').count() === 1, `${label} grid identifies primary, foreign and unique keys`);
    check(await keyHeader.evaluate(header => {
      const width = header.style.width;
      const name = header.querySelector('.nm'), badges = header.querySelector('.dbx-column-keys');
      const box = element => element.getBoundingClientRect();
      try {
        header.style.width = '110px';
        const narrow = box(badges).bottom <= box(name).top + 1;
        header.style.width = '230px';
        const wide = box(name).right <= box(badges).left && box(name).top < box(badges).bottom && box(badges).top < box(name).bottom;
        return narrow && wide;
      } finally {
        header.style.width = width;
      }
    }), `${label} constraint badges sit above narrow names and after wide names`);
    check(await page.locator('.dbx-gc[data-active-cell]').evaluate(el => parseFloat(getComputedStyle(el, '::after').borderTopWidth) >= 1), `${label} grid selection remains visible`);
    {
      await page.keyboard.press('Shift+ArrowRight');
      check(await page.locator('.dbx-grid').evaluate(grid => {
        const current = grid.querySelector('[data-active-cell]');
        const range = grid.querySelector('[data-cell]:not([data-active-cell])');
        if (!range || !current) return false;
        const rangeStyle = getComputedStyle(range, '::after'), activeStyle = getComputedStyle(current, '::after');
        const sameFill = getComputedStyle(range).backgroundColor === getComputedStyle(current).backgroundColor;
        return activeStyle.borderTopWidth === '2px' && (document.documentElement.dataset.uiStyle === 'glass'
          ? sameFill && rangeStyle.borderTopWidth === '0px'
          : !sameFill && activeStyle.borderTopColor !== rangeStyle.borderTopColor);
      }), `${label} range is continuous in glass and the active cell remains distinct`);
    }
    await shot(label + '-数据库');
    if (material === 'glass') await page.locator('.dbx-res:visible').screenshot({
      path: fileURLToPath(new URL(label + '-数据库结果区.png', artifacts)), animations: 'disabled',
    });
    await keyHeader.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '列约束详情', exact: true }).click();
    const keyDetails = page.getByRole('dialog', { name: '列约束详情', exact: true });
    check((await keyDetails.innerText()).includes('第 2 / 2 列') &&
      (await keyDetails.innerText()).includes('NC_TEST.TEST_PARENT.ID'), `${label} key details show compound position and foreign target`);
    await keyDetails.getByRole('button', { name: '关闭', exact: true }).click();
    await page.locator('.dbx-gc:not(.rn)').first().click();
    for (const [density, height] of [['compact',22], ['comfortable',30], ['standard',26]]) {
      await page.evaluate(value => {
        document.documentElement.dataset.uiDensity = value;
        window.dispatchEvent(new CustomEvent('ui-density-change'));
      }, density);
      check(await page.locator('.dbx-grow').first().evaluate((row, height) => row.getBoundingClientRect().height === height, height), `${label} ${density} result density matches virtual row geometry`);
    }
    await page.keyboard.press('F4');
    const detail = page.getByRole('region', { name: '单元格详情', exact: true });
    await detail.waitFor();
    const previousDetail = await detail.locator('pre').textContent();
    await page.keyboard.press('ArrowDown');
    check(await detail.locator('pre').textContent() !== previousDetail, `${label} F4 keeps grid navigation and follows the active cell`);
    await page.locator('.dbx-gc[aria-colindex="5"]').first().click();
    await detail.getByRole('button', { name: 'JSON 格式化', exact: true }).click();
    check((await detail.locator('pre').textContent()).includes('主数据同步校验'), `${label} long JSON can be read and formatted in the inspector`);
    check((await detail.locator('pre').boundingBox()).height >= 40, `${label} docked JSON keeps a readable body`);
    if (material === 'glass') await shot(label + '-数据库长值详情');
    await detail.getByRole('button', { name: '关闭详情', exact: true }).click();
    check(await page.locator('.dbx-grid').evaluate(grid => grid.scrollWidth > grid.clientWidth), `${label} wide results scroll within the grid`);
    await page.getByRole('button', { name: '显示选项', exact: true }).click();
    await page.getByRole('menuitem', { name: /结果列布局/ }).click();
    const columns = page.getByRole('dialog', { name: '结果列布局', exact: true });
    await columns.getByRole('searchbox', { name: '查找结果列' }).fill('detail_json');
    check(await columns.locator('.dbx-column-list > div').count() === 1, `${label} column layout supports searchable fields`);
    await columns.getByRole('button', { name: '完成', exact: true }).click();
    await page.locator('.dbx-result-secondary > summary:visible').click();
    await page.getByRole('button', { name: '查询设置', exact: true }).waitFor();
    await page.locator('.dbx-result-secondary > summary:visible').click();
    await page.getByRole('button', { name: '放大结果区', exact: true }).click();
    check(!await split.isVisible(), `${label} result focus mode hides the editor splitter`);
    await page.getByRole('button', { name: '恢复 SQL 与结果分屏', exact: true }).click();
    await split.waitFor();
    await page.getByRole('button', { name: '筛选已加载行', exact: true }).click();
    const filter = page.getByRole('textbox', { name: '在结果中筛选', exact: true });
    await filter.fill('no-match-qa');
    await page.getByText('筛选后没有匹配的行', { exact: true }).waitFor();
    check((await page.locator('.dbx-result-view-state').textContent()).includes('匹配 0 / 已加载 3 行'), `${label} filter scope and empty results are explicit`);
    await filter.press('Escape');
    {
      await page.locator('.dbx-editor .view-line').getByText(/TEST_TABLE/).first().click();
      await page.getByRole('button', { name: /^主子表联查 ·/ }).click();
      const candidate = page.locator('.dbx-sql-action-view .monaco-list-row.action.focused');
      const selection = await candidate.evaluate(async row => {
        const probe = document.createElement('span');
        probe.style.background = 'hsl(var(--selection-bg))';
        row.append(probe);
        const expected = getComputedStyle(probe).backgroundColor;
        probe.remove();
        await new Promise(resolve => requestAnimationFrame(resolve));
        const style = getComputedStyle(row);
        return { expected, fill: style.backgroundColor, marker: style.boxShadow };
      });
      check(selection.fill === selection.expected && selection.marker.includes('inset') && selection.marker.includes('0px 0px 0px 1px'),
        `${label} SQL menus use the shared selection fill and marker: ${JSON.stringify(selection)}`);
      await shot(label + '-SQL联查');
      await page.keyboard.press('Escape');
      await page.locator('.dbx-sql-action-view').waitFor({ state: 'hidden' });
    }
    await page.getByRole('button', { name: '更多数据库操作', exact: true }).click(); await page.getByRole('menu').first().waitFor();
    check(await page.getByRole('menu').first().evaluate(el => document.documentElement.dataset.uiStyle === 'glass' ? getComputedStyle(el).backdropFilter.includes('blur') : getComputedStyle(el).backdropFilter === 'none'), `${label} menus use the selected material`);
    await shot(label + '-菜单');
    if (material === 'glass') {
      const cdp = await context.newCDPSession(page);
      const menu = page.getByRole('menu').first();
      for (const [feature, value] of [['prefers-reduced-transparency', 'reduce'], ['forced-colors', 'active']]) {
        await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: feature, value }] });
        check(await menu.evaluate((el, query) => matchMedia(query).matches &&
          getComputedStyle(el).backdropFilter === 'none' &&
          getComputedStyle(document.querySelector('.app-shell')).backgroundImage === 'none' &&
          getComputedStyle(document.querySelector('.wb-root .wb-tree')).backgroundColor.startsWith('rgb(') &&
          getComputedStyle(document.querySelector('.wb-layout')).backgroundColor.startsWith('rgb('), `(${feature}: ${value})`), `${label} ${feature} makes shell and popup opaque`);
      }
      await cdp.send('Emulation.setEmulatedMedia', { features: [] });
      await cdp.detach();
    }
    await page.keyboard.press('Escape');
    await navigate('设置'); await page.locator('.wb-settings-page').waitFor();
    await page.locator('.wb-settings-menu button').filter({ hasText: '外观与启动' }).click();
    await page.getByRole('radio', { name: '经典', exact: true }).click();
    await page.waitForFunction(() => document.documentElement.dataset.uiStyle === 'classic');
    check(await page.evaluate(() => localStorage.getItem('ncforge.ui-style') === 'classic'), `${label} classic material selection persists`);
    await page.getByRole('radio', { name: '柔光玻璃', exact: true }).click();
    await page.waitForFunction(() => document.documentElement.dataset.uiStyle === 'glass');
    check(await page.locator('.wb-settings-body .srow').evaluateAll(rows => rows.every(el => getComputedStyle(el).borderBottomColor === 'rgba(0, 0, 0, 0)')), `${label} settings have no repeated row separators`);
    check(await page.locator('.wb-settings-body .ui-card').evaluateAll(cards => cards.length > 0 && cards.every(el => {
      const style = getComputedStyle(el);
      return style.borderRadius === '0px' && style.boxShadow === 'none' && style.backgroundColor === 'rgba(0, 0, 0, 0)';
    })), `${label} settings sections share a continuous reading surface`);
    if (material === 'classic') { await page.getByRole('radio', { name: '经典', exact: true }).click(); await page.waitForFunction(() => document.documentElement.dataset.uiStyle === 'classic'); }
    check(await page.evaluate(() => {
      const current = document.querySelector('.settings-appearance-preview[data-material="' + document.documentElement.dataset.uiStyle + '"]');
      const alternative = document.querySelector('.settings-appearance-preview:not([data-material="' + document.documentElement.dataset.uiStyle + '"])');
      const style = selector => getComputedStyle(document.querySelector(selector));
      return !!alternative && getComputedStyle(current.querySelector('.appearance-preview-window')).backgroundImage === style('.app-shell').backgroundImage &&
        getComputedStyle(current.querySelector('.appearance-preview-chrome')).backgroundColor === style('.app-topbar').backgroundColor &&
        getComputedStyle(current.querySelector('.appearance-preview-nav')).backgroundColor === style('.wb-root .wb-tree').backgroundColor &&
        getComputedStyle(alternative.querySelector('.appearance-preview-nav')).backgroundColor !== style('.wb-root .wb-tree').backgroundColor;
    }), `${label} settings preview uses the same material surfaces`);
    const materialInfo = page.getByRole('button', {name:'「界面材质」的详细说明', exact:true});
    await materialInfo.click();
    check(await page.locator('.ui-info-popover').evaluate(el =>
      getComputedStyle(el).backdropFilter.includes('blur') === (document.documentElement.dataset.uiStyle === 'glass')),
    `${label} settings information uses the selected floating material`);
    await materialInfo.click();
    await page.locator('.ui-info-popover').waitFor({state:'hidden'});
    await shot(label + '-设置');
    await page.locator('.wb-settings-menu button').filter({ hasText: '存储与性能' }).click();
    const autoClean = page.getByRole('switch', { name: '空闲时自动清理', exact: true });
    check(await autoClean.getAttribute('aria-checked') === 'true' &&
      await hasFill(autoClean, glass ? 'hsl(var(--selection-bg))' : 'hsl(var(--primary))') &&
      await hasFill(autoClean.locator('.sw-thumb'), glass ? 'hsl(var(--selection-marker))' : 'white'),
    `${label} enabled settings switch uses the appropriate material`);
    check(await hasFill(page.locator('.storage-nav [aria-pressed="true"]'), 'hsl(var(--selection-bg))'), `${label} storage navigation uses the shared selection`);
    await navigate('元数据'); await page.locator('.meta-workbench').waitFor();
    const search = page.getByRole('textbox', { name: '搜索元数据组件', exact: true });
    check(await search.evaluate(el => getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)' && parseFloat(getComputedStyle(el).borderTopWidth) === 0), `${label} metadata search has one surface`);
    await search.focus(); check(await page.locator('.meta-search').evaluate(el => parseFloat(getComputedStyle(el).outlineWidth) === 2), `${label} metadata search focus remains clear`);
    await page.evaluate(() => document.activeElement?.blur());
    const emptyMetadata = page.locator('.meta-empty-state');
    check(await emptyMetadata.getByRole('button', { name: '打开元数据资源', exact: true }).count() === 0, `${label} wide metadata omits the redundant drawer action`);
    await emptyMetadata.getByRole('button', { name: '新建组件', exact: true }).waitFor();
    const guidance = await emptyMetadata.locator('p').boundingBox();
    const action = await emptyMetadata.getByRole('button', { name: '重新索引', exact: true }).boundingBox();
    check(action.y >= guidance.y + guidance.height && action.y - guidance.y - guidance.height <= 25, `${label} metadata guidance and action are grouped`);
    await emptyMetadata.getByRole('button', { name: '新建组件', exact: true }).click();
    const newComponent = page.getByRole('dialog', { name: '新建元数据组件', exact: true });
    await newComponent.waitFor();
    await page.keyboard.press('Escape'); await newComponent.waitFor({ state: 'hidden' });
    await shot(label + '-元数据');
    await page.setViewportSize({ width: 560, height: 800 });
    await page.getByRole('button', { name: '打开元数据资源', exact: true }).click();
    const drawer = page.getByRole('dialog', { name: '元数据资源', exact: true }); await drawer.waitFor();
    if (glass) check(await hasFill(drawer, 'var(--material-drawer)'), `${label} metadata drawer follows the workbench drawer palette`);
    await shot(label + '-元数据资源-560');
    await page.keyboard.press('Escape'); await drawer.waitFor({ state: 'hidden' });
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${label} narrow metadata drawer works without page overflow`);
    check(await page.evaluate(() => window.materialViolations.length === 0), `${label} packaged CSP has no violations`);
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const [key, name, selector] of [['files','代码','.wb-code-surface'],['svn','版本','.vc-mode'],['logs','日志','.lg-page'],['db','数据库','.dbx-console'],['meta','元数据','.meta-workbench'],['settings','设置','.wb-settings-page']]) {
      if (key === 'logs') await page.evaluate(() => window.dispatchEvent(new CustomEvent('ncforge-navigate', { detail: 'logs' })));
      else await navigate(name);
      await page.locator('.wb-root[data-tool="' + key + '"]').waitFor(); await page.locator(selector).waitFor();
      if (key === 'files') await page.locator('.wb-code-body .monaco-editor').waitFor();
      const side = page.locator('.wb-tree');
      const hasSharedSide = ['files', 'svn', 'db', 'settings'].includes(key);
      if (hasSharedSide && !await side.isVisible()) {
        await page.getByRole('button',{name:'工作台布局',exact:true}).click();await page.getByRole('menuitem',{name:'资源侧栏',exact:true}).click();
      }
      const shell = await page.evaluate(() => {
        const root=document.querySelector('.wb-root'), outer=root.getBoundingClientRect(), style=getComputedStyle(root);
        const inside=el=>{const r=el.getBoundingClientRect();return r.left>=outer.left-1&&r.right<=outer.right+1&&r.top>=outer.top-1&&r.bottom<=outer.bottom+1;};
        const inner=[...root.querySelectorAll('.wb-tree,.wb-main,.wb-content-frame,.wb-bottom')].filter(el=>el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden');
        const flat = shadow => shadow === 'none' || shadow.split(/,(?![^()]*\))/).every(part => part.includes('inset'));
        return {radius:['TopLeft','TopRight','BottomRight','BottomLeft'].every(corner=>parseFloat(style['border'+corner+'Radius'])===14),shadow:style.boxShadow!=='none',clipped:style.overflow==='hidden'&&!root.contains(document.elementFromPoint(outer.left+1,outer.top+1)),inner:inner.every(el=>inside(el)&&getComputedStyle(el).borderTopLeftRadius==='0px'&&flat(getComputedStyle(el).boxShadow)),status:inside(root.querySelector('.wb-status')),outside:document.querySelector('.app-header').getBoundingClientRect().bottom<=outer.top&&document.querySelector('.app-side').getBoundingClientRect().right<=outer.left,overflow:document.documentElement.scrollWidth>innerWidth};
      });
      measurements.push({theme,material,page:key,shell});
      check(shell.radius&&shell.shadow&&shell.clipped&&shell.inner&&shell.status&&shell.outside&&!shell.overflow, `${label} ${key} resources, document and status share one clipped shell`);
      if (hasSharedSide) {
        await side.waitFor();
        const seam = await side.evaluate(el => {
          const { right, top, height } = el.getBoundingClientRect();
          const main = el.parentElement.querySelector('.wb-main-with-inspector').getBoundingClientRect();
          return { gap: main.left - right, x: right, y: Math.round(top + height / 2) };
        });
        check(Math.abs(seam.gap) < 0.5, `${label} ${key} sidebar meets the document without a gutter`);
        if (key === 'files') {
          const splitter = page.getByRole('separator', { name: '调整侧栏宽度', exact: true });
          const width = (await side.boundingBox()).width;
          await page.mouse.move(seam.x + 3, seam.y);
          await page.mouse.down();
          await page.mouse.move(seam.x + 23, seam.y);
          await page.mouse.up();
          check((await side.boundingBox()).width > width, `${label} flush sidebar still resizes by dragging`);
          const widened = (await side.boundingBox()).width;
          await splitter.focus();
          await page.keyboard.press('ArrowLeft');
          check((await side.boundingBox()).width < widened, `${label} flush sidebar still resizes by keyboard`);
          check(await splitter.evaluate(el => getComputedStyle(el).outlineStyle === 'none' &&
            getComputedStyle(el, '::before').opacity === '1'), `${label} keyboard focus highlights the handle only`);
          await page.keyboard.press('ArrowLeft');
        }
      } else {
        check(await page.locator('.wb-main-with-inspector').evaluate(el =>
          Math.abs(el.getBoundingClientRect().left - el.parentElement.getBoundingClientRect().left) < 0.5
        ), `${label} ${key} workbench leaves no space for the hidden shared sidebar`);
      }
      if (key === 'logs') {
        check(await page.locator('.lg-list').evaluate(el => getComputedStyle(el).boxShadow === 'none' &&
          getComputedStyle(el).backdropFilter === 'none'), `${label} log list remains a flat reading surface`);
        if (glass) check(await hasFill(page.locator('.lg-list'), 'hsl(var(--card))') &&
          await hasFill(page.locator('.lg-head-wrap'), 'hsl(var(--background))'), `${label} log reading and control surfaces use the glass palette`);
      }
      if (key === 'meta' && glass) check(await hasFill(page.locator('.meta-resource-panel:not(.is-drawer)'), 'color-mix(in srgb, var(--material-shell) 62%, var(--material-resource))') &&
        await hasFill(page.locator('.meta-resource-panel .meta-side'), 'transparent'), `${label} metadata sidebar paints a single shell-toned surface`);
      if (key === 'logs') check(await hasFill(page.locator('.lg-chip[data-on]').first(), 'hsl(var(--selection-bg))'), `${label} log source filter uses the shared selection`);
      if (key === 'logs') {
        const selectedMode = page.locator('.ux-segment button[aria-pressed="true"]');
        check(await hasFill(selectedMode, glass ? 'hsl(var(--selection-bg))' : 'hsl(var(--primary))'),
          `${label} log mode selection uses the appropriate material`);
      }
      if (['files', 'db', 'meta'].includes(key)) {
        const tabs = page.locator('.wb-root :is(.wb-tab, .wb-ptab, .dbx-rtab, .meta-document-tab, .vc-mode-btn):visible');
        check(await tabs.evaluateAll((elements, glass) => elements.length > 0 && elements.every(el => {
          const style = getComputedStyle(el);
          const radius = style.getPropertyValue('--r-control').trim();
          return style.borderTopLeftRadius === radius && style.borderBottomLeftRadius === (glass ? radius : '0px') &&
            (!glass || style.boxShadow === 'none');
        }), glass), `${label} ${key} workbench tabs use the selected material treatment`);
      }
      if (key === 'svn') {
        check(await page.locator('.vc-mode .vc-mode-btn[aria-current="page"]').evaluate((el, glass) => {
          const style = getComputedStyle(el);
          if (glass) return style.borderBottomLeftRadius === style.getPropertyValue('--r-control').trim() && style.boxShadow === 'none';
          return style.borderBottomLeftRadius === '0px' && style.boxShadow.includes('inset');
        }, glass), `${label} version view uses the selected material treatment`);
      }
      await shot(label+'-'+key+'-整体外壳');
      if(key==='files') {
        await page.locator('.wb-global-search').click();
        await page.getByLabel('快速导航输入', {exact:true}).fill('Demo');
        const match = page.locator('.qp-title mark').first();
        check(await hasFill(match, 'hsl(var(--selection-marker) / .18)'), `${label} search text match uses the shared teal tint`);
        if (glass) {
          await page.getByRole('button', {name:'完整搜索', exact:true}).click();
          const scope = page.getByRole('button', {name:/^全部工程/, pressed:true});
          check(await hasFill(scope, 'hsl(var(--selection-bg))') &&
            await scope.evaluate(el => getComputedStyle(el).borderTopColor === 'rgba(0, 0, 0, 0)'),
          `${label} full search scope has a soft fill without a hard border`);
        }
        await page.keyboard.press('Escape');
        {
          const activeRow = page.locator('.wb-tree .wb-row[data-active]').first();
          await activeRow.waitFor();
          await activeRow.click();
          await page.locator('.wb-tree-list').focus();
          const focused = await activeRow.evaluate(row => getComputedStyle(row).backgroundColor);
          await page.locator('.wb-code-body .monaco-editor .view-line').first().click();
          const inactive = await activeRow.evaluate(row => ({
            fill: getComputedStyle(row).backgroundColor,
            marker: getComputedStyle(row).boxShadow,
            outside: !row.closest('.wb-tree-list').matches(':focus-within'),
          }));
          check(inactive.outside && inactive.fill !== focused && inactive.marker === 'none', `${label} tree keeps a distinct fill without a stripe when focus moves to the editor`);
        }
        if(!await page.locator('.wb-bottom').isVisible())await page.getByRole('button',{name:'显示面板',exact:true}).click();
        const bottom=page.locator('.wb-bottom');await bottom.waitFor();
        check(await bottom.evaluate(el=>getComputedStyle(el).borderTopLeftRadius==='0px'&&getComputedStyle(el).boxShadow==='none'&&el.closest('.wb-root')!==null),`${label} code bottom panels belong to the shared shell`);
        await page.getByRole('tab',{name:'运行',exact:true}).click();
        const resize=page.getByRole('separator',{name:'调整底部面板高度',exact:true});const height=(await bottom.boundingBox()).height;
        await resize.focus();await page.keyboard.press('ArrowUp');check((await bottom.boundingBox()).height>height,`${label} shared shell keeps keyboard panel resizing`);await page.keyboard.press('ArrowDown');
        await page.locator('.wb-service-entry').click();await page.locator('.sc-panel').waitFor();
        check(await page.locator('.sc-panel').evaluate(el=>el.closest('.wb-root')!==null),`${label} NC service and logs stay in the shared shell`);
        await page.locator('.sc-log-pane:not([hidden]) .sc-log-empty').getByText('尚无控制台输出',{exact:true}).waitFor();
        check(await hasFill(page.locator('.sc-log-pane:not([hidden]) .sc-log-levels [aria-pressed="true"]').first(), 'hsl(var(--selection-bg))'), `${label} service log filter uses the shared selection`);
        const logToggle = page.locator('.sc-log-pane:not([hidden]) .sc-log-button[aria-pressed="true"]:enabled').first();
        await logToggle.hover();
        check(await hasFill(logToggle, 'hsl(var(--selection-bg))'), `${label} selected log control keeps its fill on hover`);
        check(await page.locator('.sc-panel .sc-log-error').count()===0,`${label} service console loads its normal empty state without errors`);
        check(await page.locator('.sc-panel .sc-run-toolbar,.sc-panel .sc-log-toolbar,.sc-panel .sc-log-footer').evaluateAll(elements=>elements.length===5&&elements.every(el=>getComputedStyle(el).borderBottomColor==='rgba(0, 0, 0, 0)'&&getComputedStyle(el).borderTopColor==='rgba(0, 0, 0, 0)')),`${label} service toolbars and footer have no hard horizontal seams`);
        await shot(label+'-服务-整体外壳');
        await page.getByRole('tab',{name:'问题',exact:true}).click();
      }
      if (theme === 'light' && material === 'classic' || theme === 'dark' && material === 'glass') {
        for(const width of key === 'files' ? [1024,560,400] : [1024,560]) {
          await page.setViewportSize({width,height:800});
          if(width<=560) {
            await page.locator('.wb-side-backdrop').waitFor({state:'hidden'});
            check(!await page.locator('.wb-tree-close').isVisible(), `${label} ${key} ${width}px document opens without a resource drawer`);
            const reachable = await page.locator('.app-topbar button:visible:enabled').evaluateAll(buttons => buttons.every(button => {
              const rect = button.getBoundingClientRect();
              return button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
            }));
            check(reachable, `${label} ${key} ${width}px header controls can be clicked without overlap`);
          }
          check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&parseFloat(getComputedStyle(document.querySelector('.wb-root')).borderBottomLeftRadius)===14),`${label} ${key} ${width}px shell stays within the viewport`);
          if(width===560)await shot(label+'-'+key+'-整体外壳-560');
        }
        await page.setViewportSize({width:1440,height:900});
      }
    }
    check(await page.evaluate(()=>window.materialViolations.length===0),`${label} all pages respect packaged CSP`);
    await context.close();
  }
  check(errors.length === 0, 'No page script errors');
  await writeFile(new URL('验收结果.json', artifacts), JSON.stringify({ passed, errors, measurements }, null, 2) + '\n');
  console.log(JSON.stringify({ passed, errors }, null, 2));
} catch (error) {
  if (page && !page.isClosed()) { await shot('失败现场'); console.log(JSON.stringify({ error: error.message, errors, lastMeasurement: measurements.at(-1), body: (await page.locator('body').innerText()).slice(0, 5000) }, null, 2)); }
  throw error;
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
