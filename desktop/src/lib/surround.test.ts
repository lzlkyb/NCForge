import { describe, expect, it } from "vitest";
import { matchSurround, selectedLines, surroundLines, SURROUND_ACTIONS } from "./surround";

const CODE = [
  "public void save() {",
  "    int rows = 0;",
  "    return rows;",
  "}",
];

describe("surroundLines", () => {
  it("if 包裹：内层 +4 空格，块占 4 行（原 2 行 + 首尾）", () => {
    const r = surroundLines(CODE, 1, 2, "if");
    expect(r.lines).toEqual([
      "public void save() {",
      "    if (COND) {",
      "        int rows = 0;",
      "        return rows;",
      "    }",
      "}",
    ]);
    expect(r.start).toBe(1);
    expect(r.end).toBe(4);
  });

  it("try 的多行 catch 按选区缩进对齐", () => {
    const r = surroundLines(CODE, 1, 2, "try");
    expect(r.lines.slice(1, 8)).toEqual([
      "    try {",
      "        int rows = 0;",
      "        return rows;",
      "    } catch (Exception e) {",
      "        e.printStackTrace();",
      "    }",
      "}",
    ]);
  });

  it("空行不补缩进（否则保存时的尾空格清理会让 diff 抖动）", () => {
    const r = surroundLines(["    a();", "", "    b();"], 0, 2, "block");
    expect(r.lines).toEqual(["    {", "        a();", "", "        b();", "    }"]);
  });

  it("制表符缩进的文件按 tab 递进，不混入空格", () => {
    const r = surroundLines(["\tint a = 1;"], 0, 0, "while", "\t");
    expect(r.lines).toEqual(["\twhile (COND) {", "\t\tint a = 1;", "\t}"]);
  });

  it("占位符位置指向 COND，列号是这个词的首字符", () => {
    const r = surroundLines(CODE, 1, 1, "if");
    // 第 2 行（1-based），缩进 4 + "if (" 4 个字符，COND 从第 9 列开始
    expect(r.placeholder).toEqual({ line: 2, column: 9, length: 4 });
    expect(r.lines[1].slice(8, 12)).toBe("COND");
  });

  it("for 的占位符是循环上界 N", () => {
    const r = surroundLines(CODE, 1, 1, "for");
    const line = r.lines[r.placeholder!.line - 1];
    expect(line.slice(r.placeholder!.column - 1, r.placeholder!.column - 1 + r.placeholder!.length)).toBe("N");
  });

  it("越界与反向区间都夹到有效范围，不抛错", () => {
    expect(surroundLines(CODE, 99, 99, "block").lines).toHaveLength(CODE.length + 2);
    const reversed = surroundLines(CODE, 2, 1, "block");
    expect(reversed.start).toBe(1);
    expect(reversed.lines[1]).toBe("    {");
  });

  it("空文件返回空结果，不生成孤立的花括号", () => {
    expect(surroundLines([], 0, 0, "if")).toEqual({ lines: [], start: 0, end: 0 });
  });
});

describe("selectedLines", () => {
  it("拖选到下一行行首时退一行，避免把空行包进去", () => {
    expect(selectedLines({ line: 3, column: 5 }, { line: 6, column: 1 }, false)).toEqual({ start: 3, end: 5 });
  });

  it("同一行里选到行首（单行选区）不退行", () => {
    expect(selectedLines({ line: 4, column: 1 }, { line: 4, column: 1 }, true)).toEqual({ start: 4, end: 4 });
  });

  it("反向选区按上下顺序归位", () => {
    expect(selectedLines({ line: 9, column: 2 }, { line: 5, column: 3 }, false)).toEqual({ start: 5, end: 9 });
  });
});

describe("matchSurround", () => {
  it("空查询返回全部动作", () => {
    expect(matchSurround("  ")).toHaveLength(SURROUND_ACTIONS.length);
  });

  it("英文键、中文名、拼音都能命中", () => {
    expect(matchSurround("try").map((a) => a.id)).toEqual(["try"]);
    expect(matchSurround("循环").map((a) => a.id)).toEqual(["for", "while"]);
    expect(matchSurround("kuai").map((a) => a.id)).toEqual(["block"]);
  });

  it("没有匹配时返回空数组（浮层显示空态，不回落成全部）", () => {
    expect(matchSurround("zzz")).toEqual([]);
  });
});
