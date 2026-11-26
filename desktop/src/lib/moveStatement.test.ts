import { describe, expect, it } from "vitest";
import { moveStatement, type MoveResult } from "./moveStatement";

const apply = (lines: readonly string[], result: MoveResult): string[] => {
  if (!result.ok) throw new Error(`expected ok, got ${result.reason}`);
  const { from, to, text } = result.move;
  return [...lines.slice(0, from), ...text, ...lines.slice(to + 1)];
};

const NESTED = [
  "public void save() {",
  "    int rows = 0;",
  "    if (rows > 0) {",
  "        rows--;",
  "    }",
  "    return rows;",
  "}",
];

describe("语句级上下移动", () => {
  it("两条简单语句互换", () => {
    const two = ["public void save() {", "    int rows = 0;", "    return rows;", "}"];
    expect(apply(two, moveStatement(two, 2, 2, "up"))).toEqual([
      "public void save() {",
      "    return rows;",
      "    int rows = 0;",
      "}",
    ]);
    expect(apply(two, moveStatement(two, 1, 1, "down"))).toEqual([
      "public void save() {",
      "    return rows;",
      "    int rows = 0;",
      "}",
    ]);
  });

  it("多行 if 块作为一个整体移动，不被拆散", () => {
    const up = moveStatement(NESTED, 5, 5, "up");
    expect(up.ok).toBe(true);
    if (up.ok) {
      expect(up.move.text).toEqual([
        "    return rows;",
        "    if (rows > 0) {",
        "        rows--;",
        "    }",
      ]);
      expect(up.move.start).toBe(2);
      expect(up.move.end).toBe(2);
      expect(up.move.cursor).toBe(2);
    }
    const down = moveStatement(NESTED, 2, 2, "down");
    expect(down.ok).toBe(true);
    if (down.ok) expect(down.move.start).toBe(3);
  });

  it("光标落在 `}` 上时移动的是整个块", () => {
    const r = moveStatement(NESTED, 4, 4, "up");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.move.text[0]).toBe("    if (rows > 0) {");
  });

  it("空行不算语句，交给调用方退化成行级移动", () => {
    const blank = ["void a() {", "", "    x();", "}"];
    expect(moveStatement(blank, 1, 1, "up")).toEqual({ ok: false, reason: "not-a-statement" });
  });

  it("方法体内第一条语句不能上移出 {", () => {
    expect(moveStatement(NESTED, 1, 1, "up")).toEqual({ ok: false, reason: "boundary" });
    expect(moveStatement(NESTED, 5, 5, "down")).toEqual({ ok: false, reason: "boundary" });
  });

  it("多行调用（括号跨行）整体移动", () => {
    const call = [
      "void a() {",
      "    log(",
      "        one,",
      "        two);",
      "    done();",
      "}",
    ];
    const r = moveStatement(call, 4, 4, "up");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.move.text).toEqual(["    done();", "    log(", "        one,", "        two);"]);
  });

  it("for 的多行头部不会被拆成三条语句", () => {
    const loop = [
      "void a() {",
      "    for (int i = 0;",
      "         i < n;",
      "         i++) {",
      "        work();",
      "    }",
      "    done();",
      "}",
    ];
    // 光标在循环头中间：整块（含头）作为一个单元
    const head = moveStatement(loop, 2, 2, "up");
    expect(head).toEqual({ ok: false, reason: "boundary" });
    // 光标在循环体最后一条语句上：不能把语句搬出 for，光标应放到 for 行再移动
    const body = moveStatement(loop, 4, 4, "down");
    expect(body).toEqual({ ok: false, reason: "boundary" });
    // 光标在 for 头：整块与 done() 交换
    const block = moveStatement(loop, 1, 1, "down");
    expect(block.ok).toBe(true);
    if (block.ok) expect(block.move.text[0]).toBe("    done();");
  });

  it("字符串里的花括号与分号不参与深度计算", () => {
    const s = [
      "void a() {",
      '    String t = "}{ ;";',
      "    done();",
      "}",
    ];
    const r = moveStatement(s, 2, 2, "up");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.move.text).toEqual(['    done();', '    String t = "}{ ;";']);
  });

  it("多行选区跨两条语句时整段移动", () => {
    const three = ["void a() {", "    one();", "    two();", "    three();", "}"];
    const r = moveStatement(three, 1, 2, "down");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.move.text).toEqual(["    three();", "    one();", "    two();"]);
      expect(r.move.start).toBe(2);
      expect(r.move.end).toBe(3);
    }
  });
});
