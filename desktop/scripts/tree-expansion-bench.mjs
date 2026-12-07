// Read-only probe of the production FileTree/keyboard projection on an existing NC project.
// node scripts/tree-expansion-bench.mjs --root=C:/work/aier/newar --out=.cache/tree-before.json
import assert from "node:assert/strict";
import { build } from "esbuild";
import { readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve, win32 } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { execFileSync } from "node:child_process";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const arg = name => process.argv.find(value => value.startsWith("--" + name + "="))?.slice(name.length + 3);
const root = arg("root");
assert.ok(root, "Pass --root=<existing NC project>; the project is read only.");
const project = win32.normalize(resolve(root));
const cp = readFileSync(win32.join(project, ".classpath"), "utf8");
const sources = [...new Set([...cp.matchAll(/<classpathentry\b[^>]*>/g)].flatMap(([tag]) => {
  if (!/\bkind=["']src["']/.test(tag)) return [];
  const path = tag.match(/\bpath=["']([^"']+)["']/)?.[1];
  if (!path || /^[\\/]|:/.test(path) || path.split(/[\\/]/).includes("..")) return [];
  const full = win32.join(project, path);
  return existsSync(full) ? [full] : [];
}))];
const roots = new Map([[project, sources]]);
const dirs = {};
const indexes = new Map();
const hiddenDirs = new Set([".svn", ".git", ".settings", ".nc-compile", ".externaltoolbuilders", ".ncforge"]);
const read = path => readdirSync(path, { withFileTypes: true }).filter(entry => !hiddenDirs.has(entry.name.toLowerCase()));
const started = performance.now();
for (const source of sources.filter(path => win32.basename(path).toLowerCase() !== "resources")) {
  const index = [];
  const pending = [source];
  while (pending.length) {
    const dir = pending.pop();
    const entries = read(dir);
    const items = entries.map(entry => ({ name: entry.name, isDir: entry.isDirectory(), size: 0 }));
    dirs[dir] = { status: "ok", items };
    const subdirs = entries.filter(entry => entry.isDirectory());
    if (dir !== source && (subdirs.length < entries.length || !subdirs.length)) index.push({ relative: win32.relative(source, dir), isPackage: true });
    for (const entry of subdirs) {
      const full = win32.join(dir, entry.name);
      if (/^[$_\p{L}][$_\p{L}\p{N}]*$/u.test(entry.name) && !entry.isSymbolicLink()) pending.push(full);
      else index.push({ relative: win32.relative(source, full), isPackage: false });
    }
  }
  index.sort((a, b) => a.relative.toLowerCase().replace(/\\/g, ".").localeCompare(b.relative.toLowerCase().replace(/\\/g, ".")));
  indexes.set(source, index);
}
dirs[project] = { status: "ok", items: read(project).filter(entry => entry.isDirectory() || ![".project", ".classpath", ".dependency", ".module_prj"].includes(entry.name.toLowerCase())).map(entry => ({ name: entry.name, isDir: entry.isDirectory(), size: 0 })) };
const scanMs = performance.now() - started;
const bundled = await build({
  stdin: { contents: 'export { flattenTree } from "./src/lib/treeNav"; export { packageChildren } from "./src/lib/packageTree";', resolveDir: desktop, loader: "ts" },
  bundle: true, platform: "node", format: "cjs", write: false,
  plugins: [{ name: "no-ipc", setup(builder) {
    builder.onLoad({ filter: /[\\/]tauri\.ts$/ }, () => ({ contents: 'export const invoke = async () => { throw new Error("No IPC in projection benchmark"); }; export const listen = async () => () => {};', loader: "ts" }));
    if (process.argv.includes("--baseline")) builder.onLoad({ filter: /[\\/]packageTree\.ts$/ }, () => ({ contents: execFileSync("git", ["show", "HEAD:desktop/src/lib/packageTree.ts"], { cwd: desktop, encoding: "utf8" }), loader: "ts" }));
  } }],
});
const module = { exports: {} };
new Function("module", "exports", "require", bundled.outputFiles[0].text)(module, module.exports, createRequire(import.meta.url));
const { flattenTree, packageChildren } = module.exports;
const largest = [...indexes].sort((a, b) => b[1].length - a[1].length)[0];
assert.ok(largest, "No Java source roots found");
const [source, packages] = largest;
const packagePath = packages.find(entry => entry.isPackage);
assert.ok(packagePath, "No packages found");
const target = win32.join(source, packagePath.relative);
const options = { compact: true, packageRoots: roots, packageIndexes: indexes };
const summarize = values => ({ minMs: +Math.min(...values).toFixed(2), medianMs: +[...values].sort((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(2), maxMs: +Math.max(...values).toFixed(2) });
const samples = {};
for (const [label, expanded] of [
  ["openSource", new Set([project, source])],
  ["openPackage", new Set([project, source, target])],
  ["eightSources", new Set([project, ...[...indexes].sort((a, b) => b[1].length - a[1].length).slice(0, 8).map(([path]) => path), target])],
]) {
  const times = [];
  for (let i = 0; i < 7; i++) {
    const start = performance.now();
    const rows = flattenTree(dirs, expanded, project, options);
    assert.ok(rows.some(row => row.path === target));
    // Rendering projects the same children again; include that work, not only navigation.
    packageChildren(source, dirs[source].items, { hoist: false, dirs }, roots, indexes);
    if (expanded.has(target)) packageChildren(target, dirs[target].items, { hoist: false, dirs }, roots, indexes);
    times.push(performance.now() - start);
  }
  samples[label] = { ...summarize(times), samplesMs: times.map(value => +value.toFixed(2)) };
}
const report = { project, sourceRoots: sources.length, indexedSourceRoots: indexes.size, packages: [...indexes.values()].reduce((n, entries) => n + entries.length, 0), largestSource: source, largestPackages: packages.length, scannedDirectories: Object.keys(dirs).length - 1, scanMs: +scanMs.toFixed(2), samples };
if (arg("fixture-out")) {
  // Source-root discovery walks project/module/src parents before entering a Java root.
  for (const source of sources) {
    let parent = win32.dirname(source);
    while (parent.length > project.length) {
      if (!dirs[parent]) dirs[parent] = { status: "ok", items: read(parent).map(entry => ({ name: entry.name, isDir: entry.isDirectory(), size: 0 })) };
      parent = win32.dirname(parent);
    }
  }
  const output = resolve(desktop, arg("fixture-out"));
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify({ project, cp, sources, dirs, indexes: [...indexes], source, target }));
}
if (arg("out")) {
  const output = resolve(desktop, arg("out"));
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(report, null, 2) + "\n");
}
console.log(JSON.stringify(report, null, 2));
