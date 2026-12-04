/* global window, performance, requestAnimationFrame, cancelAnimationFrame, document */
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';

/** Exercise the built module Worker under the application's real CSP, without database writes. */
export async function acceptImportWorker(page, artifacts, entry) {
  const workers = { started: 0, closed: 0 };
  page.on('worker', worker => {
    if (!worker.url().includes('importFileWorker')) return;
    workers.started++; worker.on('close', () => workers.closed++);
  });
  const dialog = page.getByRole('dialog', { name: '导入数据到 TEST_TABLE' });
  const open = async () => {
    await page.getByRole('button', { name: '导入', exact: true }).click();
    await dialog.waitFor();
  };
  await open();
  const measurements = [];
  for (const format of ['csv', 'json']) {
    const rows = Array.from({ length: 200000 }, (_, i) => [String(i), 'C' + i, '凭证' + i]);
    const text = format === 'json' ? JSON.stringify(rows.map(([ID, CODE, NAME]) => ({ ID, CODE, NAME })))
      : 'ID,CODE,NAME\n' + rows.map(row => row.join(',')).join('\n');
    await page.evaluate(() => {
      window.importFrames = []; window.importSampling = true;
      cancelAnimationFrame(window.importFrame);
      const generation = window.importGeneration = (window.importGeneration ?? 0) + 1;
      window.importChangedAt = undefined;
      document.querySelector('[role=dialog] input[type=file]').addEventListener('change', () => { window.importChangedAt = performance.now(); }, { once: true });
      let previous;
      const frame = () => {
        if (window.importGeneration !== generation) return;
        const now = performance.now();
        // Playwright builds buffer uploads in the page before change; that work
        // is test transport, so start at the same event as a native file picker.
        if (window.importChangedAt !== undefined) {
          window.importFrames.push(now - (previous ?? window.importChangedAt)); previous = now;
        }
        if (window.importSampling) window.importFrame = requestAnimationFrame(frame);
      };
      window.importFrame = requestAnimationFrame(frame);
    });
    await dialog.locator('input[type=file]').setInputFiles({ name: 'large.' + format, mimeType: 'application/octet-stream', buffer: Buffer.from(text) });
    await dialog.getByText('3 列 · 200000 行', { exact: true }).waitFor();
    const { frames, ms } = await page.evaluate(() => {
      window.importSampling = false; cancelAnimationFrame(window.importFrame);
      return { frames: window.importFrames, ms: performance.now() - window.importChangedAt };
    });
    const sorted = frames.slice(1).sort((a, b) => a - b);
    measurements.push({ format, rows: rows.length, bytes: Buffer.byteLength(text), ms,
      frames: frames.length, frameP95: sorted[Math.floor((sorted.length - 1) * .95)], maxFrame: Math.max(...frames) });
    await page.waitForFunction(() => document.querySelector('[role=dialog] [role=status]') === null);
    assert.equal(page.workers().filter(worker => worker.url().includes('importFileWorker')).length, 0, 'finished parser is released');
  }
  // Closing while the parser is held proves cancellation; a tiny worker response
  // could otherwise finish before the cancel button is clicked.
  await page.route('**/assets/importFileWorker-*.js', route => route.fulfill({ contentType: 'text/javascript', body: 'self.onmessage=()=>{};' }));
  await dialog.locator('input[type=file]').setInputFiles({ name: 'held.csv', mimeType: 'text/csv', buffer: Buffer.alloc(300000, 'x') });
  await dialog.getByRole('status').filter({ hasText: '读取文件中' }).waitFor();
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => !document.querySelector('[role=dialog]'));
  // Worker close is asynchronous relative to React's unmount cleanup.
  await page.waitForTimeout(100);
  assert.equal(page.workers().filter(worker => worker.url().includes('importFileWorker')).length, 0, 'closing terminates the pending parser');
  await open();
  assert.equal(await dialog.getByRole('button', { name: '开始导入', exact: true }).isDisabled(), true, 'old result cannot reappear');
  assert.equal((await page.evaluate(() => window.dbCalls)).filter(call => call.cmd === 'db_import_rows').length, 0);
  assert.equal(workers.started, 3); assert.equal(workers.closed, 3);
  const result = { entry, browser: page.context().browser().version(), measurements, workers, cancelled: true, databaseWrites: 0 };
  await writeFile(new URL('import-worker.json', artifacts), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result));
  for (const measurement of measurements) {
    assert.ok(measurement.frameP95 <= 50, 'file parsing must keep frame P95 within 50ms');
    assert.ok(measurement.maxFrame <= 100, 'file parsing must not block a frame for over 100ms');
  }
}
