import { test } from "node:test";
import assert from "node:assert/strict";
import { SERIAL, evaluate, formatTable, groupSamples, normalize } from "./completion-budget.mjs";

test("原始样本按段分组，非法样本丢弃", () => {
  const summary = groupSamples([
    { seg: "sync", ms: 4 },
    { seg: "sync", ms: 6 },
    { seg: "sync", ms: -1 },
    { seg: "lsp", ms: 900 },
    { kind: "keydown", ms: 5 },
  ]);
  assert.deepEqual(summary.sync, { n: 2, p50: 4, p95: 6, max: 6 });
  assert.deepEqual(summary.lsp, { n: 1, p50: 900, p95: 900, max: 900 });
  assert.equal(summary.keydown, undefined);
});

test("normalize 同时吃 summary 与 samples 两种形态", () => {
  assert.equal(normalize({ summary: { lsp: { n: 1, p50: 100, p95: 100, max: 100 } } }).summary.lsp.n, 1);
  assert.equal(normalize({ samples: [{ seg: "convert", ms: 12 }] }).summary.convert.p50, 12);
  assert.deepEqual(normalize(null).summary, {});
});

test("占比只在串行四段内计算，catalog 不参与", () => {
  const { rows, dominant, serialP50 } = evaluate({
    sync: { n: 20, p50: 5, p95: 8, max: 10 },
    lsp: { n: 20, p50: 90, p95: 400, max: 1200 },
    convert: { n: 20, p50: 5, p95: 6, max: 7 },
    render: { n: 20, p50: 10, p95: 20, max: 30 },
    catalog: { n: 12, p50: 300, p95: 600, max: 900 },
  });
  assert.equal(serialP50, 110);
  assert.equal(dominant, "lsp");
  const bySeg = Object.fromEntries(rows.map((r) => [r.seg, r]));
  assert.equal(bySeg.sync.share, "5%");
  assert.equal(bySeg.lsp.share, "82%");
  assert.equal(bySeg.catalog.share, "-");
  assert.equal(bySeg.catalog.serial, false);
});

test("没采到的段标未测而不是消失", () => {
  const { rows, unmeasured } = evaluate({ lsp: { n: 3, p50: 50, p95: 60, max: 70 } });
  assert.deepEqual(unmeasured, ["sync", "convert", "render"]);
  assert.equal(rows.find((r) => r.seg === "sync").p50, "-");
  assert.equal(rows.length, SERIAL.length);
});

test("未知段露出来，不静默丢", () => {
  const { rows } = evaluate({ lsp: { n: 1, p50: 1, p95: 1, max: 1 }, resolve: { n: 1, p50: 2, p95: 2, max: 2 } });
  const extra = rows.find((r) => r.seg === "resolve");
  assert.ok(extra);
  assert.match(extra.label, /未知段/);
});

test("表格按中文双宽对齐，串行四段都在", () => {
  const { rows } = evaluate({});
  const lines = formatTable(rows).split("\n");
  assert.equal(lines.length, 2 + SERIAL.length);
  assert.match(formatTable(rows), /T2 jdt\.ls 往返/);
});
