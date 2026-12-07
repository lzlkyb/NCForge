// Real App/Monaco/outline/palette regression with memory IPC; never measures native JDT/disk.
/* global window, document, requestAnimationFrame */
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const output = resolve(dirname(fileURLToPath(import.meta.url)), '../.cache/code-performance/browser');
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, reducedMotion: 'reduce' });
const errors = [], matrix = [];
page.on('pageerror', error => errors.push(error.message));
page.setDefaultTimeout(20000);
try {
  await page.addInitScript(() => {
    window.__outlinePosts = [];
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      postMessage(message, ...args) {
        if (typeof message?.path === 'string' && typeof message?.text === 'string') window.__outlinePosts.push({ path: message.path, chars: message.text.length });
        return super.postMessage(message, ...args);
      }
    };
  });
  await page.goto(process.env.NCFORGE_TREE_QA_URL ?? 'http://127.0.0.1:1438/design/系统精修实施验收-2026-12-06/应用.html?production=1', { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => document.documentElement.dataset.productionReady === 'true' && window.__codePerf, null, { timeout: 120000 });
  const fixture = await page.evaluate(() => {
    const q = window.__codePerf, original = window.__TAURI_INTERNALS__.invoke;
    const root = q.getSession().root, slash = String.fromCharCode(92), path = root + slash + 'PerfLarge.java';
    const source = ['package demo;', 'public class PerfLarge {', ...Array.from({ length: 700 }, (_, i) => `  public String method${i}(String value) { return value + "long visible source text ${i}"; }`), '}'].join('\n');
    const files = Array.from({ length: 30000 }, (_, i) => `src/VoucherAction${i}.java`);
    window.__codeCalls = [];
    window.__TAURI_INTERNALS__.invoke = async (command, args, options) => {
      if (command.startsWith('search_') || command === 'fs_read_file') window.__codeCalls.push({ command, path: args?.path, linked: args?.linked });
      if (command === 'fs_read_file' && args.path === path) return { text: source, encoding: 'UTF-8', hasBom: false, eol: 'LF', lossless: true, size: source.length, mtimeMs: 1 };
      if (command === 'search_list_files') return { files, truncated: false, projects: args?.linked ? [] : undefined };
      if (command === 'search_types') return { workspace: [], jars: [], jarsPending: false, indexing: false, elapsedMs: 1 };
      if (command === 'search_workspace_symbols') return { items: [], total: 0, indexing: false, elapsedMs: 1 };
      if (command === 'search_projects') return { projects: [], errors: [], truncated: false, elapsedMs: 1 };
      if (command === 'search_library_files') return { items: [], building: false, elapsedMs: 1, truncated: false };
      return original(command, args, options);
    };
    q.requestOpenFile({ path });
    return { root, path, sourceChars: source.length };
  });
  await page.waitForFunction(path => window.__codePerf.getSession().activePath === path, fixture.path);
  await page.evaluate(() => window.__codePerf.listCommands().find(command => command.id === 'editor.outlinePin').run());
  await page.locator('.wb-outline-name', { hasText: /^method699[(]/ }).waitFor();
  const firstParses = await page.evaluate(path => window.__outlinePosts.filter(item => item.path === path).length, fixture.path);
  assert.equal(firstParses, 1, 'sticky scope, breadcrumb and outline share one worker parse');
  await page.evaluate(path => { const model = window.__codePerf.getModel(path); model.setValue(model.getValue().replace('method699(', 'updated699(')); }, fixture.path);
  await page.locator('.wb-outline-name', { hasText: /^updated699[(]/ }).waitFor();
  const editedParses = await page.evaluate(path => window.__outlinePosts.filter(item => item.path === path).length, fixture.path);
  assert.equal(editedParses, 2, 'an edit submits one new parse');
  for (const appearance of ['classic', 'glass']) for (const dark of [false, true]) {
    await page.evaluate(({ appearance, dark }) => {
      const q = window.__refinementQA; q.applyAppearance(appearance);
      if (document.documentElement.classList.contains('dark') !== dark) q.toggleTheme();
    }, { appearance, dark });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.ok(await page.locator('.wb-outline-name', { hasText: /^updated699[(]/ }).count());
    await page.screenshot({ path: resolve(output, `${appearance}-${dark ? 'dark' : 'light'}.png`), animations: 'disabled' });
    matrix.push({ appearance, dark, outlineUpdated: true });
  }
  await page.evaluate(() => window.__codePerf.openPalette('file'));
  const input = page.locator('input[aria-label="快速导航输入"]');
  for (const query of ['a', 'java', 'VoucherAction29999']) {
    await input.fill(query);
    await page.locator('.qp-li').first().waitFor();
  }
  await page.locator('.qp-li', { hasText: 'VoucherAction29999.java' }).first().waitFor();
  await input.press('Enter');
  await page.waitForFunction(() => window.__codePerf.getSession().activePath?.endsWith('VoucherAction29999.java'));
  await page.evaluate(path => window.__codePerf.requestOpenFile({ path }), fixture.path);
  await page.waitForFunction(path => window.__codePerf.getSession().activePath === path, fixture.path);
  const checks = await page.evaluate(path => ({
    editPreserved: window.__codePerf.getModel(path).getValue().includes('updated699('),
    dirty: window.__codePerf.getSession().tabs.find(tab => tab.path === path).dirty,
    fileListReads: window.__codeCalls.filter(call => call.command === 'search_list_files').length,
    outlineParses: window.__outlinePosts.filter(item => item.path === path).length,
  }), fixture.path);
  assert.equal(checks.editPreserved, true); assert.equal(checks.dirty, true);
  assert.ok(checks.fileListReads <= 2, 'typing reuses file index snapshots');
  assert.equal(checks.outlineParses, 2, 'switching back reuses the current model version');
  assert.deepEqual(errors, []);
  const report = { browser: browser.version(), nativeIPC: false, fixture, firstParses, editedParses, checks, matrix, errors };
  writeFileSync(resolve(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  await page.screenshot({ path: resolve(output, 'failure.png') }).catch(() => {});
  console.error(JSON.stringify(await page.evaluate(() => ({ ready: document.documentElement.dataset.productionReady,
    outline: [...document.querySelectorAll('.wb-outline-name')].slice(-3).map(node => node.textContent),
    parses: window.__outlinePosts, active: window.__codePerf?.getSession().activePath })).catch(() => ({}))));
  throw error;
} finally { await browser.close(); }
