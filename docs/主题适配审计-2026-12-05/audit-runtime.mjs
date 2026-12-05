import { createRequire } from 'node:module';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../../desktop/package.json', import.meta.url));
const { chromium } = require('playwright');
const out = fileURLToPath(new URL('./', import.meta.url));
const resultFile = out + (process.argv[2] ? 'runtime-' + process.argv[2].replaceAll(',', '-') + '.json' : 'runtime-findings.json');
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
const results = [], errors = [], cases = [];
page.on('pageerror', e => { errors.push(e.stack || e.message); console.log('PAGEERROR', e.stack || e.message); });
page.setDefaultTimeout(12000);
page.setDefaultNavigationTimeout(45000);
await page.route('**/src/design-preview/quality-design.tsx*', route => route.fulfill({ contentType: 'application/javascript', body: 'export {};' }));
const settle = async () => {
  await page.waitForFunction(() => [...document.querySelectorAll('.wb-root .skeleton')].every(e => !e.getBoundingClientRect().height), null, { timeout: 12000 }).catch(() => {});
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
};
const mode = async (theme, material, density = 'standard') => {
  await page.evaluate(async ({ theme, material, density }) => {
    (await import('/src/lib/theme.ts')).applyTheme(theme);
    (await import('/src/lib/appearance.ts')).applyAppearance(material);
    (await import('/src/lib/uiDensity.ts')).applyUiDensity(density);
  }, { theme, material, density });
  await settle();
};
const navigate = async scene => {
  await page.evaluate(scene => window.dispatchEvent(new CustomEvent('ncforge-navigate', { detail: scene })), scene);
  await page.locator('.wb-root[data-tool="' + scene + '"]').waitFor();
  await settle();
};
function scan() {
  const rgb = s => { const m = s.match(/^rgba?\((.+)\)$/); if (!m) return null; const v = m[1].split(/[, /]+/).map(Number); return [v[0], v[1], v[2], v[3] ?? 1]; };
  const over = (f, b) => [...f.slice(0, 3).map((v, i) => v * f[3] + b[i] * (1 - f[3])), 1];
  const lum = c => c.slice(0, 3).map(x => x / 255).map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0);
  const failures = [];
  for (const e of document.querySelectorAll('.app-shell *,body > .ui-overlay *,body > [role=dialog] *')) {
    const text = [...e.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim();
    if (!text || text.length > 400 || e.closest('.app-side-item[data-active]')) continue;
    const box = e.getBoundingClientRect(), s = getComputedStyle(e);
    if (!box.width || !box.height || box.bottom < 0 || box.top > innerHeight || box.right < 0 || box.left > innerWidth || s.visibility !== 'visible' || e.closest('[hidden],[aria-hidden=true],:disabled')) continue;
    const at = document.elementFromPoint(Math.min(innerWidth - 1, Math.max(0, box.x + Math.min(box.width / 2, 20))), Math.min(innerHeight - 1, Math.max(0, box.y + box.height / 2)));
    if (at && at !== e && !e.contains(at) && !at.contains(e)) continue;
    let chain = [], cur = e, uncertain = false, opacity = 1;
    while (cur) { const z = getComputedStyle(cur); chain.push(z); opacity *= Number(z.opacity); cur = cur.parentElement; }
    let bg = [255, 255, 255, 1];
    for (const z of chain.reverse()) { const c = rgb(z.backgroundColor); if (c) { bg = over(c, bg); if (c[3] === 1) uncertain = false; } if (z.backgroundImage !== 'none') uncertain = true; }
    const c = rgb(s.color); if (!c) continue;
    const ink = over(c, bg), ratio = (Math.max(lum(ink), lum(bg)) + .05) / (Math.min(lum(ink), lum(bg)) + .05);
    const large = parseFloat(s.fontSize) >= 24 || (parseFloat(s.fontSize) >= 18.66 && Number(s.fontWeight) >= 700);
    if (ratio < (large ? 3 : 4.5) && opacity === 1 && !uncertain) failures.push({ text: text.slice(0, 100), cls: String(e.className).slice(0, 160), color: s.color, bg: bg.map(Math.round), ratio: +ratio.toFixed(2), font: s.fontSize });
  }
  const badControls = [...document.querySelectorAll('input[aria-invalid=true],textarea[aria-invalid=true],select[aria-invalid=true]')].filter(e => e.getBoundingClientRect().height).map(e => ({ cls: e.className, label: e.getAttribute('aria-label'), border: getComputedStyle(e).borderColor, color: getComputedStyle(e).color }));
  return { failures, badControls, skeletons: [...document.querySelectorAll('.wb-root .skeleton')].filter(e => e.getBoundingClientRect().height).length, overflow: document.documentElement.scrollWidth > innerWidth };
}
async function capture(scene, screenshot = false) {
  for (const theme of ['light', 'dark']) for (const material of ['classic', 'glass']) {
    await mode(theme, material);
    if (await page.locator('.app-shell').count() !== 1) throw new Error('Audit app lost its root: ' + scene);
    const data = await page.evaluate(scan);
    results.push({ scene, theme, material, ...data });
    if (screenshot || data.failures.length) await page.screenshot({ path: out + scene + '-' + theme + '-' + material + '.png', animations: 'disabled' });
    if (data.failures.length) console.log(scene, theme, material, JSON.stringify(data.failures));
    await writeFile(resultFile, JSON.stringify({ results, errors, cases }, null, 2));
  }
  console.log('SCENE', scene);
}
try {
  await page.goto('http://127.0.0.1:1437/ui-quality-design.html?view=table&variant=current', { waitUntil: 'domcontentloaded' });
  await page.locator('[role=grid]').first().waitFor({ timeout: 45000 });
  cases.push({ name: 'production-only', overlayCount: await page.locator('#quality-review-root > *').count() });
  for (const scene of (process.argv[2] === 'settings-only' ? [] : process.argv[2] ? process.argv[2].split(',') : ['files', 'svn', 'db', 'meta', 'logs', 'settings'])) {
    await page.goto('http://127.0.0.1:1437/ui-quality-design.html?view=table&variant=current', { waitUntil: 'domcontentloaded' });
    await page.locator('[role=grid]').first().waitFor({ timeout: 45000 });
    await navigate(scene);
    if (scene === 'meta') {
      const item = page.locator('.meta-entry').first();
      if (await item.isVisible()) await item.click();
      await settle();
    }
    if (scene === 'svn') {
      const item = page.locator('.vc-file-row').first();
      if (await item.isVisible()) await item.click();
      await settle();
    }
    await capture(scene, true);
    for (const density of ['compact', 'standard', 'comfortable']) {
      await mode('dark', 'glass', density);
      for (const width of [1024, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await settle();
        cases.push({ name: 'layout', scene, density, width, ...(await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth > innerWidth, toolbarHeight: document.querySelector('.wb-toolbar')?.getBoundingClientRect().height, topbarHeight: document.querySelector('.app-topbar')?.getBoundingClientRect().height }))) });
      }
    }
    await mode('light', 'classic');
  }
  if (process.argv[3] !== 'skip-settings') {
  await navigate('settings');
  const settings = process.argv[3] ? process.argv[3].split(',') : ['编辑器', 'SQL 格式化', '快捷键', 'NC 安装与检测', '代码智能', '编译与热替换', '工作区工程', '任务流程', '软件与组件', '配置迁移', '存储与性能', '诊断日志', '关于与支持'];
  for (let i = 0; i < settings.length; i++) {
    const button = page.locator('.wb-settings-nav-group').getByRole('button', { name: settings[i], exact: true });
    if (await button.count() !== 1) { cases.push({ name: 'settings-skipped', section: settings[i] }); continue; }
    await button.click(); await settle();
    await capture('settings-' + i);
  }
  }
  console.log('TOTAL', results.length, 'CASES', cases.length, 'ERRORS', errors.length);
} finally {
  await writeFile(resultFile, JSON.stringify({ results, errors, cases }, null, 2));
  await browser.close();
}
