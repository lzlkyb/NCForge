import { createServer } from 'node:http';
// Real Chromium font probes, without launching or packaging the native application.
/* global document */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { chromium } from 'playwright';

const root = resolve(import.meta.dirname, '..');
const html = '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fonts.css"><style>body,.dbx-grid{font:400 13px var(--font-sans)}.view-lines{font:400 13px var(--font-mono)}</style><div class="monaco-editor"><div class="view-lines">SELECT 数据库 123</div></div><div class="dbx-grid"><div class="dbx-gc">固定测试内容</div></div>';
const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://127.0.0.1').pathname;
  try {
    if (path === '/') return response.end(html);
    if (['/displayDiagnostics.js', '/displayReference.js', '/fonts.js'].includes(path)) {
      const file = path.slice(1).replace('.js', '.ts');
      let source = readFileSync(resolve(root, 'src/lib', file), 'utf8');
      source = source.replace('from "./fonts"', 'from "/fonts.js"').replace('from "./displayReference"', 'from "/displayReference.js"').replaceAll('import.meta.env.MODE', '"test"');
      response.setHeader('Content-Type', 'text/javascript');
      return response.end(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText);
    }
    if (path === '/fonts.css') {
      response.setHeader('Content-Type', 'text/css');
      return response.end(readFileSync(resolve(root, 'src/fonts.css')));
    }
    if (/^\/assets\/fonts\/[a-zA-Z0-9_-]+\.woff2$/.test(path)) {
      response.setHeader('Content-Type', 'font/woff2');
      return response.end(readFileSync(resolve(root, 'src', path.slice(1))));
    }
    response.writeHead(404).end();
  } catch { response.writeHead(500).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
const captures = [];
try {
  browser = await chromium.launch({ headless: true });
  for (const [name, scale, breakFont] of [['normal', 1, false], ['scaled', 1.5, false], ['font-failure', 1, true]]) {
    const context = await browser.newContext({ deviceScaleFactor: scale, viewport: { width: 1440, height: 900 } });
    try {
      const page = await context.newPage();
      if (breakFont) await page.route('**/JetBrainsMono.woff2', route => route.abort());
      await page.goto('http://127.0.0.1:' + server.address().port);
      const snapshot = await page.evaluate(async () => {
        await document.fonts.ready;
        const { collectDisplayDiagnostics } = await import('/displayDiagnostics.js');
        return collectDisplayDiagnostics();
      });
      assert.equal(snapshot.captureStatus, 'ok');
      assert.equal(snapshot.devicePixelRatio, scale);
      assert.equal(snapshot.fonts.probe.status, 'complete');
      assert.equal(snapshot.surfaces.filter(surface => surface.present).length, 4);
      assert.equal(snapshot.referenceAfterProbe.version, 1);
      assert.equal(snapshot.referenceAfterProbe.metrics.length, 6);
      assert(snapshot.referenceAfterProbe.metrics.every(metric => metric.latinWidth > 0 && metric.chineseWidth > 0));
      const mono = snapshot.fonts.probe.probes.find(probe => probe.family === 'JetBrains Mono');
      assert.equal(mono.status, breakFont ? 'error' : 'loaded');
      assert.equal(snapshot.fonts.probe.probes.find(probe => probe.family === 'Noto Sans SC').status, 'loaded');
      captures.push({ name, snapshot });
      console.log(name + ': PASS, DPR=' + snapshot.devicePixelRatio + ', mono=' + mono.status);
    } finally { await context.close(); }
  }
  mkdirSync(resolve(root, 'target'), { recursive: true });
  writeFileSync(resolve(root, 'target/display-diagnostics-acceptance.json'), JSON.stringify(captures, null, 2));
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
