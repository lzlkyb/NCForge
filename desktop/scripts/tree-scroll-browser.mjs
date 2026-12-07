// Full main/App browser fixture: rendering/scrolling only, not native IPC or disk timings.
/* global window, document, requestAnimationFrame, MutationObserver, Element */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const phase = process.argv.includes("--before") ? "before" : "after";
const tracing = process.argv.includes("--trace");
const output = resolve(dirname(fileURLToPath(import.meta.url)), "../.cache/tree-scroll");
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ channel: "msedge", headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, reducedMotion: "reduce" });
const errors = [];
page.on("pageerror", error => errors.push(error.message));
const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const results = [];
try {
  await page.goto(process.env.NCFORGE_TREE_QA_URL ?? "http://127.0.0.1:1438/design/系统精修实施验收-2026-12-06/应用.html?production=1", { waitUntil: "domcontentloaded", timeout: 120000 });
  await page.waitForFunction(() => document.documentElement.dataset.productionReady === "true", null, { timeout: 120000 });
  await page.evaluate(() => {
    const original = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = (cmd, args, opts) => {
      if (cmd === "fs_list_dir" || cmd === "fs_encoding_marks") return Promise.resolve([]);
      if (cmd === "nc_manifest") return Promise.resolve({ components: [], notes: [] });
      if (cmd === "fs_java_kinds") return Promise.resolve({});
      return original(cmd, args, opts);
    };
    const originalRect = Element.prototype.getBoundingClientRect;
    window.__treeGeometryReads = 0;
    Element.prototype.getBoundingClientRect = function (...args) {
      if (this.matches(".wb-tree-branch,.wb-tree-list,.wb-tree-branch .wb-row")) window.__treeGeometryReads++;
      return originalRect.apply(this, args);
    };
  });
  for (const nested of tracing ? [false] : [false, true]) {
    await page.evaluate(nested => {
      const project = ["D:", "NCForge-demo", "nc-purchase"].join("\\");
      const child = project + "\\Group000";
      const files = Array.from({ length: 3000 }, (_, i) => ({ name: "File" + String(i).padStart(4, "0") + ".txt", isDir: false, size: 10 }));
      const groups = Array.from({ length: 240 }, (_, i) => ({ name: "Group" + String(i).padStart(3, "0"), isDir: true, size: 0 }));
      window.__treePerf.setRevealMode("off");
      window.__treePerf.setPackageView(false);
      window.__treePerf.setSession({ tree: { root: project, expanded: new Set(nested ? [project, child] : [project]), marks: {}, dirs: { [project]: { status: "ok", items: nested ? groups : files }, [child]: { status: "ok", items: files } } } });
    }, nested);
    await frame(); await frame();
    const cdp = tracing ? await page.context().newCDPSession(page) : null;
    const events = [];
    if (cdp) {
      cdp.on("Tracing.dataCollected", ({ value }) => events.push(...value));
      await cdp.send("Tracing.start", { categories: "devtools.timeline,disabled-by-default-devtools.timeline,disabled-by-default-v8.cpu_profiler", transferMode: "ReportEvents" });
      await cdp.send("Profiler.enable"); await cdp.send("Profiler.start");
    }
    results.push(await page.locator(".wb-tree-list").evaluate(async (el, nested) => {
      el.scrollTop = 0;
      for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
      window.__treeGeometryReads = 0;
      const startHeight = el.scrollHeight, intervals = [];
      let previous = 0, minHeight = startHeight, maxRows = 0, lostChildFrames = 0, mutations = 0;
      const observer = new MutationObserver(records => { mutations += records.length; });
      observer.observe(el, { subtree: true, childList: true });
      for (let i = 0; i < 120; i++) {
        const now = await new Promise(requestAnimationFrame);
        if (previous) intervals.push(now - previous);
        previous = now;
        minHeight = Math.min(minHeight, el.scrollHeight);
        maxRows = Math.max(maxRows, el.querySelectorAll(".wb-row").length);
        if (nested && !el.querySelector(".wb-tree-branch .wb-tree-branch")) lostChildFrames++;
        const p = i < 60 ? i / 59 : (119 - i) / 59;
        el.scrollTop = Math.min(12000, startHeight - el.clientHeight) * p;
      }
      for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
      observer.disconnect();
      intervals.sort((a, b) => a - b);
      return { scenario: nested ? "expanded-child-3000-files-240-siblings" : "3000-files", p50: intervals[Math.floor(intervals.length * .5)], p95: intervals[Math.floor(intervals.length * .95)], maxFrame: intervals.at(-1), slowFrames: intervals.filter(value => value > 25).length, geometryReads: window.__treeGeometryReads, mutations, startHeight, minHeight, maxRows, lostChildFrames };
    }, nested));
    if (cdp) {
      const { profile } = await cdp.send("Profiler.stop");
      const complete = new Promise(resolve => cdp.once("Tracing.tracingComplete", resolve));
      await cdp.send("Tracing.end"); await complete;
      writeFileSync(resolve(output, "scroll-trace.json"), JSON.stringify({ traceEvents: events }));
      writeFileSync(resolve(output, "scroll-profile.json"), JSON.stringify(profile));
      await cdp.detach();
    }
  }
  await frame();
  await page.screenshot({ path: resolve(output, phase + ".png") });
  const matrix = [];
  if (phase === "after" && !tracing) {
    await page.evaluate(() => {
      const project = ["D:", "NCForge-demo", "nc-purchase"].join("\\");
      const files = Array.from({ length: 3000 }, (_, i) => ({ name: "File" + String(i).padStart(4, "0") + (i === 0 ? "_VeryLongResourceName".repeat(8) : "") + ".txt", isDir: false, size: 10 }));
      window.__treePerf.setPackageView(true);
      window.__treePerf.setSession({ tree: { root: project, expanded: new Set([project]), expandedPackages: new Set([project]), marks: {}, dirs: { [project]: { status: "ok", items: files } } } });
    });
    for (const appearance of ["classic", "glass"]) for (const dark of [false, true]) for (const density of ["compact", "standard", "comfortable"]) {
      await page.evaluate(({ appearance, dark, density }) => {
        const qa = window.__refinementQA; qa.applyAppearance(appearance); qa.applyUiDensity(density);
        if (document.documentElement.classList.contains("dark") !== dark) qa.toggleTheme();
      }, { appearance, dark, density });
      await frame(); await frame();
      const list = page.locator(".wb-tree-list");
      await list.focus(); await page.keyboard.press("End"); await frame(); await frame();
      assert.equal(await list.locator('.wb-row[aria-selected="true"]').getAttribute("aria-label"), "File2999.txt");
      assert.ok(await list.locator(".wb-row").count() < 150, "End keeps a bounded DOM");
      const lastVisible = await list.evaluate(el => {
        const a = el.querySelector('.wb-row[aria-selected="true"]').getBoundingClientRect(), b = el.getBoundingClientRect();
        return a.top >= b.top && a.bottom <= b.bottom;
      });
      assert.ok(lastVisible, "End scrolls the selected row into view");
      await page.keyboard.press("Home"); await frame(); await frame();
      const checks = await list.evaluate(el => {
        const row = el.querySelector('.wb-row[aria-selected="true"]'), a = row.getBoundingClientRect(), b = el.getBoundingClientRect();
        return { rowHeight: a.height, firstVisible: a.top >= b.top && a.bottom <= b.bottom && row.getAttribute("aria-label").startsWith("File0000"), horizontalOverflow: el.scrollWidth > el.clientWidth, rows: el.querySelectorAll(".wb-row").length };
      });
      assert.ok(checks.firstVisible && checks.horizontalOverflow && checks.rows < 150);
      assert.equal(checks.rowHeight, density === "comfortable" ? 30 : 27);
      if (appearance === "classic" && !dark && density === "standard") {
        await page.keyboard.press("F2"); await list.locator(".wb-tree-edit-input").waitFor({ state: "visible" });
        await page.keyboard.press("Escape"); await frame(); await frame();
        assert.ok(await list.locator(".wb-row").count() < 150, "Canceling rename restores windowing");
      }
      await list.evaluate(el => { el.scrollLeft = el.scrollWidth; }); await frame();
      assert.ok(await list.evaluate(el => el.scrollLeft > 0), "Long names retain horizontal scrolling");
      await list.evaluate(el => { el.scrollLeft = 0; });
      if (density === "standard") await page.screenshot({ path: resolve(output, appearance + (dark ? "-dark" : "-light") + ".png") });
      matrix.push({ appearance, dark, density, ...checks, lastVisible });
    }
  }
  const report = { phase, browser: browser.version(), nativeIPC: false, results, matrix, errors };
  writeFileSync(resolve(output, phase + (tracing ? "-trace" : "") + ".json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
  assert.deepEqual(errors, []);
  if (phase === "after") for (const result of results) {
    assert.equal(result.minHeight, result.startHeight, "Scrolling must preserve expanded content height");
    assert.equal(result.lostChildFrames, 0, "Expanded child must remain mounted");
    assert.ok(result.maxRows < 400, "Leaf DOM must remain bounded");
    assert.ok(result.p95 < 75, "Scroll P95 stays below the measured 100ms regression");
  }
} finally { await browser.close(); }
