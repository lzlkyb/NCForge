import { describe, expect, it } from "vitest";
import { TREE_WINDOW_MIN, TREE_WINDOW_OVERSCAN, TREE_ROW_H, treeWindowRange, treeWindowable } from "./treeWindowRange";

/**
 * 判据取自真机的一屏：1440×900 下树视口约 810px、standard 行高 27px ⇒ 一屏 30 行。
 */
const VIEW = 810;
const ROW = TREE_ROW_H;

describe("树窗口区间", () => {
  it("在顶部时从第 0 行开始，多渲染一屏 overscan", () => {
    expect(treeWindowRange(0, VIEW, 3000, ROW)).toEqual({ start: 0, end: 30 + TREE_WINDOW_OVERSCAN });
  });

  it("滚到中间时窗口跟着滚动位置走，上下各留 overscan", () => {
    const firstRowTop = -27000; // 第 1000 行贴在视口顶
    expect(treeWindowRange(firstRowTop, VIEW, 3000, ROW)).toEqual({
      start: 1000 - TREE_WINDOW_OVERSCAN,
      end: 1030 + TREE_WINDOW_OVERSCAN,
    });
  });

  it("滚到底时右端被行数夹住，不会越界", () => {
    const firstRowTop = -(3000 * ROW - VIEW);
    const { start, end } = treeWindowRange(firstRowTop, VIEW, 3000, ROW);
    expect(end).toBe(3000);
    expect(start).toBeGreaterThan(2900);
    expect(start).toBeLessThan(3000);
  });

  it("行数少于 overscan 时整层都渲染", () => {
    expect(treeWindowRange(0, VIEW, 10, ROW)).toEqual({ start: 0, end: 10 });
  });

  it("行高或视口高度拿不到（jsdom / 隐藏态）时退化成全量，不切错", () => {
    expect(treeWindowRange(0, 0, 3000, ROW)).toEqual({ start: 0, end: 3000 });
    expect(treeWindowRange(0, VIEW, 3000, 0)).toEqual({ start: 0, end: 3000 });
    expect(treeWindowRange(0, VIEW, 0, ROW)).toEqual({ start: 0, end: 0 });
  });
});

describe("是否需要切窗口", () => {
  it("大目录且行高固定才切", () => {
    expect(treeWindowable(3000, false)).toBe(true);
    expect(treeWindowable(TREE_WINDOW_MIN, false)).toBe(true);
  });

  it("有成员行 / SVN 作者行时不切（行高会变）", () => {
    expect(treeWindowable(3000, true)).toBe(false);
  });

  it("小目录不切，避免为几十行引入额外的重排", () => {
    expect(treeWindowable(TREE_WINDOW_MIN - 1, false)).toBe(false);
  });
});
