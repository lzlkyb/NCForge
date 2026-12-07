// CPU-only production-function probe; no Tauri/JDT timings or user files are modified.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cache = resolve(desktop, '.cache/code-performance');
mkdirSync(cache, { recursive: true });
const sources = ['fuzzy.ts', 'javaParameterHints.ts', 'javaLambdaHints.ts'];
const baselinePath = resolve(cache, 'baseline-sources.json');
if (process.argv.includes('--capture-before')) writeFileSync(baselinePath, JSON.stringify(Object.fromEntries(sources.map(name => [name, readFileSync(resolve(desktop, 'src/lib', name), 'utf8')]))));
const before = process.argv.includes('--before');
const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, 'utf8')) : {};
const built = await build({
  stdin: { contents: 'export { rankFiles, fuzzyMatch } from "./src/lib/fuzzy"; export { registerJavaParameterHints } from "./src/lib/javaParameterHints";', resolveDir: desktop, loader: 'ts' },
  bundle: true, platform: 'node', format: 'cjs', write: false,
  plugins: [{ name: 'cpu-fixture', setup(builder) {
    builder.onLoad({ filter: /(monacoSetup|langProviderContext|lang|editorPrefs|workspaceEpoch)\.ts$/ }, args => {
      const name = basename(args.path);
      const stubs = {
        'monacoSetup.ts': 'export const monaco = { languages: { registerInlayHintsProvider: (_, provider) => globalThis.__hintProvider = provider } };',
        'langProviderContext.ts': 'export const context = async () => { throw new Error("No semantic targets in CPU fixture"); };',
        'lang.ts': 'export const langRequest = async () => null; export const langCapabilityEpoch = () => 1;',
        'editorPrefs.ts': 'export const getEditorPrefs = () => ({ inlayHints: true });',
        'workspaceEpoch.ts': 'export const workspaceEpoch = () => 1;',
      };
      return { contents: stubs[name], loader: 'ts' };
    });
    if (before) builder.onLoad({ filter: /(fuzzy|javaParameterHints|javaLambdaHints)\.ts$/ }, args => ({ contents: baseline[basename(args.path)], loader: 'ts' }));
  } }],
});
const module = { exports: {} };
new Function('module', 'exports', 'require', built.outputFiles[0].text)(module, module.exports, createRequire(import.meta.url));
const { rankFiles, registerJavaParameterHints } = module.exports;
const summarize = values => ({ medianMs: +[...values].sort((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(2), maxMs: +Math.max(...values).toFixed(2) });
const files = Array.from({ length: 30000 }, (_, i) => {
  const name = `VoucherAction${i}.java`, dir = `m${i % 220}/src/client/nc/ui/p${i % 500}`;
  return { name, dir, rel: `${dir}/${name}`, path: `C:/fixture/${dir}/${name}` };
});
const rankings = {};
for (const query of ['a', 'java', 'VoucherAction29999']) {
  const samples = [];
  for (let n = 0; n < 7; n++) {
    const started = performance.now(), hits = rankFiles(files, query, 50);
    assert.equal(hits.length, query === 'VoucherAction29999' ? 1 : 50);
    samples.push(performance.now() - started);
  }
  rankings[query] = summarize(samples);
}
registerJavaParameterHints();
// Keep below the editor's 2000-line/2-MiB degradation thresholds while stressing text copies.
const source = ('/* 中文注释: notACall(1,2) ' + 'masked source text '.repeat(18) + '*/\nint value = 1;\n').repeat(800);
const samples = [], copies = [];
for (let round = 0; round < 7; round++) {
  let reads = 0;
  const model = { getValue: () => { reads++; return source; }, getVersionId: () => 1, isDisposed: () => false,
    getOffsetAt: ({ lineNumber }) => (lineNumber - 1) * 20, getLineMaxColumn: () => 20 };
  const started = performance.now();
  for (let n = 1; n <= 20; n++) await globalThis.__hintProvider.provideInlayHints(model, { startLineNumber: n * 10, endLineNumber: n * 10 + 30 }, { isCancellationRequested: false });
  samples.push(performance.now() - started); copies.push(reads);
}
delete globalThis.__hintProvider;
let parityCases = 0;
if (!before && baseline['fuzzy.ts']) {
  const originalBuild = await build({ stdin: { contents: baseline['fuzzy.ts'], loader: 'ts' }, platform: 'node', format: 'cjs', write: false });
  const original = { exports: {} };
  new Function('module', 'exports', originalBuild.outputFiles[0].text)(original, original.exports);
  let seed = 42;
  const random = max => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % max; };
  const alphabet = 'aAbBcC/_.$中文';
  for (let n = 0; n < 1500; n++) {
    const text = Array.from({ length: 1 + random(35) }, () => alphabet[random(alphabet.length)]).join('');
    const query = Array.from({ length: random(6) }, () => alphabet[random(alphabet.length)]).join('');
    assert.deepEqual(module.exports.fuzzyMatch(query, text), original.exports.fuzzyMatch(query, text)); parityCases++;
  }
  for (const query of ['a', 'java', 'vc', 'src/client', 'p44/', 'VoucherAction29999', 'missing']) for (const limit of [0, 1, 9, 50]) {
    assert.deepEqual(rankFiles(files, query, limit), original.exports.rankFiles(files, query, limit)); parityCases++;
  }
}
const report = { fixture: { files: files.length, sourceChars: source.length, sourceLines: source.split('\n').length, viewportRequests: 20 }, rankings, hints: { ...summarize(samples), fullTextCopies: copies }, parityCases };
const output = resolve(cache, before ? 'before.json' : 'after.json');
writeFileSync(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
