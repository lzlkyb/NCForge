// Production components with memory-only IPC; no business files or database writes.
/* global document, window, getComputedStyle, requestAnimationFrame, innerWidth, matchMedia, CustomEvent */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const origin = process.env.NCFORGE_QA_URL || 'http://127.0.0.1:1420';
const artifacts = new URL('../../target/theme-adaptation-acceptance/', import.meta.url);
await mkdir(artifacts, { recursive: true });
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
const results = [], errors = [], previews = [];
page.on('pageerror', error => errors.push(error.message));
page.setDefaultTimeout(15000);
const check = (ok, name, details) => results.push({ name, passed: !!ok, details });
const paint = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
const mode = async (theme, material, density = 'standard') => {
  await page.evaluate(async ({ theme, material, density }) => {
    (await import('/src/lib/theme.ts')).applyTheme(theme);
    (await import('/src/lib/appearance.ts')).applyAppearance(material);
    (await import('/src/lib/uiDensity.ts')).applyUiDensity(density);
  }, { theme, material, density });
  await paint();
};
const navigate = async scene => {
  await page.evaluate(scene => window.dispatchEvent(new CustomEvent('ncforge-navigate', { detail: scene })), scene);
  await page.locator('.wb-root[data-tool="' + scene + '"]').waitFor();
};
const shot = name => page.screenshot({ path: fileURLToPath(new URL(name + '.png', artifacts)), animations: 'disabled' });
const fillMatches = (locator, token) => locator.evaluate((element, token) => {
  const probe = document.createElement('span');
  probe.style.backgroundColor = token;
  element.append(probe);
  const expected = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return { actual: getComputedStyle(element).backgroundColor, expected };
}, token);
async function contrast(selector, name) {
  const samples = await page.locator(selector).evaluateAll(elements => elements.map(element => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const rgba = value => {
      ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = value; ctx.fillRect(0, 0, 1, 1);
      const p = ctx.getImageData(0, 0, 1, 1).data;
      return [p[0], p[1], p[2], p[3] / 255];
    };
    const over = (a, b) => [...a.slice(0, 3).map((v, i) => v * a[3] + b[i] * (1 - a[3])), 1];
    const lum = c => c.slice(0, 3).map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0);
    let current = element; const chain = [];
    while (current) { chain.unshift(getComputedStyle(current)); current = current.parentElement; }
    let bg = [255, 255, 255, 1], uncertain = false;
    for (const style of chain) {
      const color = rgba(style.backgroundColor);
      if (color[3] === 1) uncertain = false;
      bg = over(color, bg);
      if (style.backgroundImage !== 'none') uncertain = true;
    }
    const style = getComputedStyle(element), ink = over(rgba(style.color), bg);
    const ratio = (Math.max(lum(ink), lum(bg)) + .05) / (Math.min(lum(ink), lum(bg)) + .05);
    return { text: element.textContent, color: style.color, background: bg, ratio, uncertain, visible: element.getBoundingClientRect().height > 0 };
  }));
  const visible = samples.filter(s => s.visible);
  check(visible.length > 0 && visible.every(s => !s.uncertain && s.ratio >= 4.5), name, visible);
}
async function mountSearch() {
  await page.evaluate(async () => {
    // Use Vite's exact module URLs to avoid loading a second React instance.
    const main = await (await fetch('/src/main.tsx')).text();
    const reactUrl = main.match(/from "([^"\n]*\/react\.js\?[^"\n]*)"/)[1];
    const domUrl = main.match(/from "([^"\n]*\/react-dom_client\.js\?[^"\n]*)"/)[1];
    const react = await import(reactUrl), dom = await import(domUrl);
    const React = react.default ?? react, ReactDOM = dom.default ?? dom;
    const { SearchEditPanel } = await import('/src/components/search/SearchEditPanel.tsx');
    const host = document.createElement('div'); host.id = 'theme-search-probe';
    Object.assign(host.style, { position: 'fixed', inset: '120px 40px 140px 100px', zIndex: '100', display: 'flex' });
    document.querySelector('.app-shell').append(host);
    const root = ReactDOM.createRoot(host);
    window.__themeSearchUnmount = () => { root.unmount(); host.remove(); };
    const projectRoot = ['D:', 'NCForge-demo', 'nc-purchase'].join(String.fromCharCode(92));
    root.render(React.createElement(SearchEditPanel, { root: projectRoot, hits: [{ path: 'OrderServiceImpl.java', line: 1, text: '', ranges: [] }], onClose() {} }));
  });
  await page.locator('#theme-search-probe input').waitFor();
}
try {
  await page.goto(origin + '/ui-quality-design.html?view=table&production=1', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.locator('[role=grid]').first().waitFor({ timeout: 45000 });
  for (const theme of ['light', 'dark']) for (const material of ['classic', 'glass']) {
    const id = theme + '-' + material;
    console.log('SCENE', id);
    await mode(theme, material);
    for (const [density, height] of [['compact', 36], ['standard', 40], ['comfortable', 44]]) {
      await mode(theme, material, density);
      check(await page.locator('.app-topbar').evaluate(e => e.getBoundingClientRect().height) === height, id + '-' + density + ' density');
    }
    await mode(theme, material);
    await navigate('files');
    await page.locator('.wb-file-ext').first().waitFor();
    await page.locator('.wb-tree-list').first().focus(); await paint();
    await contrast('.wb-row[data-active] .wb-file-ext,.wb-tab[data-active] .wb-file-ext', id + ' extension focused');
    await contrast('.wb-row .vc-badge-label[data-st="mod"]', id + ' status focused');
    await page.locator('.app-side button').first().focus(); await paint();
    await contrast('.wb-row[data-active] .wb-file-ext,.wb-tab[data-active] .wb-file-ext', id + ' extension inactive');
    await contrast('.wb-row .vc-badge-label[data-st="mod"]', id + ' status inactive');
    await shot(id + '-files');
    await navigate('svn');
    await page.locator('.vc-file-row').first().click(); await paint();
    await contrast('.vc-file-row .vc-badge-label[data-st="mod"]', id + ' SVN status');
    await navigate('meta');
    await page.locator('.meta-entry').first().click();
    await page.locator('.meta-tag-key').first().waitFor();
    await contrast('.meta-tag-key', id + ' metadata PK');
    await shot(id + '-meta');
    await navigate('settings');
    await page.locator('.settings-appearance-preview').first().waitFor();
    previews.push(await page.evaluate(({ theme, material }) => {
      const keys = ['background','chrome','foreground','card','card-foreground','popover','popover-foreground','primary','primary-foreground','secondary','secondary-foreground','muted','muted-foreground','accent','accent-foreground','border','input','ring'];
      const read = element => {
        const values = {};
        for (const key of keys) {
          const probe = document.createElement('span'); probe.style.color = 'hsl(var(--' + key + '))'; element.append(probe);
          values[key] = getComputedStyle(probe).color; probe.remove();
        }
        return values;
      };
      const nodes = [...document.querySelectorAll('.settings-appearance-preview')];
      return { theme, material, actual: read(document.documentElement), previews: nodes.map(e => ({ material: e.dataset.material, palette: read(e), selected: getComputedStyle(e.querySelector('.selected')).backgroundColor })), rail: (() => { const probe = document.createElement('span'); probe.style.backgroundColor = 'hsl(var(--selection-bg))'; document.querySelector('.app-side').append(probe); const c = getComputedStyle(probe).backgroundColor; probe.remove(); return c; })() };
    }, { theme, material }));
    await shot(id + '-appearance');
    await page.locator('.info-trigger').first().click();
    await page.locator('.ui-info-popover').waitFor();
    const popover = await fillMatches(page.locator('.ui-info-popover'), 'var(--material-floating)');
    check(popover.actual === popover.expected, id + ' InfoPopover floating', popover);
    await shot(id + '-popover');
    await page.keyboard.press('Escape');
    await page.locator('.ui-info-popover').waitFor({ state: 'hidden' });
    await navigate('db');
    await page.evaluate(async () => (await import('/src/lib/dbStore.ts')).openConnDialog(null));
    await page.locator('.dbx-conn-dialog').waitFor(); await paint();
    const scrim = await fillMatches(page.locator('.ui-overlay:visible').last(), 'var(--material-scrim)');
    check(scrim.actual === scrim.expected, id + ' Modal scrim', scrim);
    await shot(id + '-modal');
    await page.keyboard.press('Escape');
    await page.locator('.dbx-conn-dialog').waitFor({ state: 'hidden' });
    await mountSearch();
    const save = page.locator('#theme-search-probe').getByRole('button', { name: '保存 0 行', exact: true });
    check(await save.isDisabled(), id + ' search unchanged disabled');
    await page.locator('#theme-search-probe input').fill('package nc.impl.purchase;');
    await page.mouse.move(1, 1); await page.waitForTimeout(220);
    const enabled = page.locator('#theme-search-probe').getByRole('button', { name: '保存 1 行', exact: true });
    const fill = await fillMatches(enabled, material === 'glass' ? 'var(--material-action-fill)' : 'hsl(var(--primary-solid))');
    check(await enabled.isEnabled() && fill.actual === fill.expected, id + ' search primary', fill);
    await enabled.hover();
    // Let the existing hover transition settle before reading its final color.
    await page.waitForTimeout(220);
    if (material === 'glass') {
      const hover = await fillMatches(enabled, 'var(--material-action-hover)');
      check(hover.actual === hover.expected, id + ' search hover', hover);
    }
    await page.keyboard.press('Tab');
    await shot(id + '-search');
    await page.evaluate(() => window.__themeSearchUnmount());
    await page.setViewportSize({ width: 1024, height: 900 }); await paint();
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), id + ' narrow shell');
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  for (const state of previews) for (const preview of state.previews) {
    const expected = previews.find(s => s.theme === state.theme && s.material === preview.material);
    check(JSON.stringify(preview.palette) === JSON.stringify(expected.actual), state.theme + '-' + state.material + ' preview ' + preview.material + ' isolated', { actual: preview.palette, expected: expected.actual });
    check(preview.selected === expected.rail, state.theme + '-' + state.material + ' preview ' + preview.material + ' navigation', { actual: preview.selected, expected: expected.rail });
  }
  await mode('dark', 'glass');
  await page.keyboard.press('Control+Shift+r');
  await page.locator('.qp').waitFor();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
  check(await page.locator('.qp').evaluate(e => matchMedia('(prefers-reduced-transparency: reduce)').matches && getComputedStyle(e).backdropFilter === 'none'), 'reduced transparency');
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  check(await page.locator('.qp').evaluate(e => { const s = getComputedStyle(e); return s.backdropFilter === 'none' && s.boxShadow === 'none'; }), 'forced colors');
  check(errors.length === 0, 'no page errors', errors);
} finally {
  await writeFile(new URL('results.json', artifacts), JSON.stringify({ results, errors, previews }, null, 2));
  await browser.close();
}
const failures = results.filter(r => !r.passed);
console.log(JSON.stringify({ passed: results.length - failures.length, total: results.length, failures, errors }, null, 2));
assert.equal(failures.length, 0, 'Theme adaptation regressions; see target/theme-adaptation-acceptance/results.json');
