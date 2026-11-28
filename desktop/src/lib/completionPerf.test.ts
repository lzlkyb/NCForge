import { beforeEach, describe, expect, it } from "vitest";
import { ALL_SEGMENTS, SERIAL_SEGMENTS, begin, clear, record, recordAt, snapshot, summarize } from "./completionPerf";

beforeEach(() => clear());

describe("补全分段采样", () => {
  it("空样本：摘要为空，不报错", () => {
    expect(summarize()).toEqual({});
    expect(snapshot().samples).toHaveLength(0);
  });

  it("按段分组取整，p95 用最近秩不插值", () => {
    [4, 6, 8, 10, 12].forEach((ms) => recordAt("sync", ms));
    recordAt("lsp", 905.4);
    const s = summarize();
    expect(s.sync).toEqual({ n: 5, p50: 8, p95: 12, max: 12 });
    expect(s.lsp).toEqual({ n: 1, p50: 905, p95: 905, max: 905 });
  });

  it("丢弃非法样本，不让它们污染百分位", () => {
    recordAt("convert", Number.NaN);
    recordAt("convert", -5);
    recordAt("convert", Number.POSITIVE_INFINITY);
    recordAt("convert", 7);
    expect(snapshot().samples).toHaveLength(1);
    expect(summarize().convert?.p95).toBe(7);
  });

  it("startedAt=0 视为「没开始计时」，不记样本（未启用构建走的就是这条路）", () => {
    record("sync", 0);
    expect(snapshot().samples).toHaveLength(0);
    expect(begin()).toBeGreaterThanOrEqual(0);
    record("sync", begin());
    expect(snapshot().samples).toHaveLength(1);
  });

  it("超过 500 条只保留最近样本", () => {
    for (let i = 0; i < 520; i += 1) recordAt("lsp", i);
    const { samples } = snapshot();
    expect(samples).toHaveLength(500);
    expect(samples[samples.length - 1].ms).toBe(519);
  });

  it("段清单与串行口径一致：catalog 是旁路，不进串行", () => {
    expect(SERIAL_SEGMENTS).toEqual(["sync", "lsp", "convert", "render"]);
    expect(ALL_SEGMENTS).toContain("catalog");
    expect(SERIAL_SEGMENTS).not.toContain("catalog");
  });
});
