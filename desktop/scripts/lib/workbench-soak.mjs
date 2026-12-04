/* global document */
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';

/** Same-phase, GC-cooled samples over real elapsed time; no accelerated-duration claims. */
export async function soakWorkbench({ page, inspector, minutes, artifacts, rail, tab, codeInput, errors }) {
  assert.ok(Number.isFinite(minutes) && minutes > 0 && minutes <= 120);
  const startedAt = new Date().toISOString(), started = performance.now();
  const duration = minutes * 60000;
  const samples = [];
  let rounds = 0;
  const snapshot = async () => {
    await codeInput.focus();
    // Monaco's delayed highlights/widgets must finish in both samples; forcing
    // GC before their disposal timers run counts transient detached UI as retained.
    await page.waitForTimeout(1500);
    await inspector.send('HeapProfiler.collectGarbage');
    const counters = await inspector.send('Memory.getDOMCounters');
    samples.push({ elapsedMs: performance.now() - started, rounds, ...counters,
      heapUsedBytes: (await inspector.send('Runtime.getHeapUsage')).usedSize,
      domCensus: await page.evaluate(() => {
        const counts = {};
        for (const el of document.querySelectorAll('*')) {
          const key = el.tagName + '.' + (el.getAttribute('class') ?? '');
          counts[key] = (counts[key] ?? 0) + 1;
        }
        return counts;
      }),
      codeDraft: await page.locator('.monaco-editor .view-lines').allTextContents().then(lines => lines.some(line => line.includes('soak_preserved_draft'))),
      tabs: await page.locator('.wb-editor-group-slot .wb-tab').count(),
    });
    const progress = { startedAt, requestedMinutes: minutes, elapsedMs: performance.now() - started, rounds, samples, errors, completed: false };
    await writeFile(new URL('soak-progress.json', artifacts), JSON.stringify(progress, null, 2) + '\n');
    console.log(JSON.stringify({ soak: { elapsedMinutes: +(progress.elapsedMs / 60000).toFixed(2), rounds, counters } }));
  };
  await rail('代码').click(); await tab('Demo.java').click();
  await codeInput.focus(); await page.keyboard.press('Control+End');
  await page.keyboard.type('// soak_preserved_draft');
  await page.waitForFunction(() => [...document.querySelectorAll('.monaco-editor .view-lines')].some(el => el.textContent.includes('soak_preserved_draft')));
  // Compare the same returned-to-editor phase. The initial typed caret and the
  // tab-focused caret have different transient Monaco DOM even without a leak.
  const cycle = async () => {
    for (const label of ['数据库', '版本控制', '元数据', '日志排查', '设置', '代码']) await rail(label).click();
    for (const name of ['File00.java', 'File01.java', 'Demo.java']) await tab(name).click();
  };
  await cycle();
  await snapshot();
  let nextSample = Math.min(duration, 10 * 60000);
  while (performance.now() - started < duration) {
    await cycle();
    rounds++;
    if (performance.now() - started >= nextSample) { await snapshot(); nextSample += 10 * 60000; }
    // A typical workbench alternates interactions and reading. Bound the loop's
    // cost, and leave the event loop free while the application is idle.
    await page.waitForTimeout(Math.min(10000, Math.max(1, duration - (performance.now() - started))));
  }
  await snapshot();
  assert.ok(performance.now() - started >= duration);
  for (const sample of samples) { assert.equal(sample.tabs, 30); assert.equal(sample.codeDraft, true); }
  await codeInput.focus(); await page.keyboard.press('Control+z');
  await page.waitForFunction(() => [...document.querySelectorAll('.monaco-editor .view-lines')].every(el => !el.textContent.includes('soak_preserved_draft')));
  await rail('数据库').click();
  assert.equal(await page.getByRole('textbox', { name: 'SQL 查询编辑器', exact: true }).inputValue(), 'select 42 as preserved_draft');
  await rail('代码').click();
  const first = samples[0], last = samples[samples.length - 1];
  const stable = ['documents', 'nodes', 'jsEventListeners'].every(key => last[key] === first[key]);
  const result = { startedAt, finishedAt: new Date().toISOString(), elapsedMs: performance.now() - started, requestedMinutes: minutes,
    rounds, samples, stable, draftAndUndo: true, sqlDraft: true, errors, completed: true,
    scope: 'Production Edge frontend with memory-only backend; does not exercise native/JVM/database resource use' };
  await writeFile(new URL('soak.json', artifacts), JSON.stringify(result, null, 2) + '\n');
  assert.deepEqual(errors, []);
  assert.ok(stable, 'same-phase DOM/documents/listeners must return to baseline');
  return result;
}
