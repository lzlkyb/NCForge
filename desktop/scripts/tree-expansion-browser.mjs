// Actual main/App preview, real-workspace names, browser IPC fixture. Native IPC is not measured.
/* global window, document, requestAnimationFrame, CustomEvent, performance */
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = resolve(desktop, ".cache/tree-browser");
mkdirSync(output, { recursive: true });
const fixture = JSON.parse(readFileSync(resolve(desktop, ".cache/tree-fixture.json"), "utf8"));
const browser = await chromium.launch({ channel: "msedge", headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, reducedMotion: "reduce" });
const errors = [];
page.on("pageerror", error => errors.push(error.message));
const rowId = path => "wb-tree-row-" + encodeURIComponent(path);
const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
try {
  await page.goto(process.env.NCFORGE_TREE_QA_URL ?? "http://127.0.0.1:1438/", { waitUntil: "domcontentloaded", timeout: 120000 });
  await page.waitForFunction(() => document.documentElement.dataset.productionReady === "true", null, { timeout: 120000 });
  const paths = await page.evaluate(f => {
    const q = window.__treePerf;
    if (!q) throw Error("Rebuild the system-refinement production preview first");
    const project = ["D:", "NCForge-demo", "nc-purchase"].join("\\");
    const remap = path => path.replace(f.project, project);
    const dirs = Object.fromEntries(Object.entries(f.dirs).map(([path, state]) => [remap(path), state]));
    const indexes = new Map(f.indexes.map(([path, index]) => [remap(path), index]));
    const calls = []; window.__treeCalls = calls;
    const original = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = async (cmd, args, opts) => {
      if (cmd.startsWith("fs_") || cmd === "nc_manifest") calls.push({ cmd, ...args });
      if (cmd === "fs_read_file" && args.path.endsWith(".classpath")) return { text: f.cp };
      if (cmd === "nc_manifest") return { components: [], notes: [] };
      if (cmd === "fs_list_dir") return dirs[args.path]?.items ?? [];
      if (cmd === "fs_package_dirs") return indexes.get(args.path) ?? [];
      if (cmd === "fs_encoding_marks") return [];
      if (cmd === "fs_java_kinds") return {};
      return original(cmd, args, opts);
    };
    q.setRevealMode("off");
    q.setSession({ tree: { root: project, expanded: new Set([project]), expandedPackages: new Set([project]), dirs: { [project]: dirs[project] }, marks: {} } });
    q.setPackageView(true);
    return { source: remap(f.source), target: remap(f.target), firstFile: f.dirs[f.target].items.find(item => !item.isDir)?.name };
  }, fixture);
  assert.ok(paths.firstFile);
  await page.evaluate(path => window.dispatchEvent(new CustomEvent("ncforge-reveal-in-tree", { detail: path })), paths.source);
  const source = page.locator('[id="' + rowId(paths.source) + '"]');
  const target = page.locator('[id="' + rowId(paths.target) + '"]');
  await source.waitFor({ state: "attached" });
  if (await source.getAttribute("aria-expanded") !== "true") await source.evaluate(el => el.click());
  await target.waitFor({ state: "attached" });
  await frame();
  const samples = [];
  const fileId = rowId(paths.target + "\\" + paths.firstFile);
  for (let i = 0; i < 5; i++) {
    samples.push(await page.evaluate(async ({ id, fileId }) => {
      const start = performance.now(); document.getElementById(id).click();
      while (!document.getElementById(fileId)) {
        if (performance.now() - start > 3000) throw Error("Package expansion exceeded 3000ms");
        await new Promise(requestAnimationFrame);
      }
      await new Promise(requestAnimationFrame);
      return +(performance.now() - start).toFixed(2);
    }, { id: rowId(paths.target), fileId }));
    await target.evaluate(el => el.click()); await frame();
  }
  const calls = await page.evaluate(() => window.__treeCalls);
  const packageReads = calls.filter(call => call.cmd === "fs_list_dir" && call.path === paths.target).length;
  const sourceScans = calls.filter(call => call.cmd === "fs_package_dirs" && call.path === paths.source).length;
  assert.equal(packageReads, 1, "Reopening must reuse the directory cache");
  assert.equal(sourceScans, 1, "Reopening must not rescan the source root");
  assert.deepEqual(errors, []);
  const report = { project: fixture.project, source: fixture.source, package: fixture.target, clickToPaintMs: samples, packageReads, sourceScans, errors, nativeIPC: false };
  writeFileSync(resolve(output, "after.json"), JSON.stringify(report, null, 2) + "\n");
  await page.screenshot({ path: resolve(output, "after.png") });
  console.log(JSON.stringify(report, null, 2));
} finally { await browser.close(); }
