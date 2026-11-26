// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { javaPalette, javaSemanticToken, javaTokenRules } from "./javaColors";

describe("括号六档色", () => {
  it("浅/深各六色且互不相同（同色等于没上色）", () => {
    for (const theme of ["light", "dark"] as const) {
      const bracket = javaPalette(theme).bracket;
      expect(bracket).toHaveLength(6);
      expect(new Set(bracket).size).toBe(6);
    }
  });

  it("不与 punctuation 同色，也不与任何 token 色撞", () => {
    for (const theme of ["light", "dark"] as const) {
      const palette = javaPalette(theme);
      const tokenColors = Object.entries(palette)
        .flatMap(([key, value]) => (key === "bracket" || typeof value !== "string" ? [] : [value]));
      expect(tokenColors.length).toBeGreaterThan(10);
      for (const hex of palette.bracket) expect(tokenColors).not.toContain(hex);
    }
  });
});

describe("static 修饰符", () => {
  it("只补斜体，不写 foreground（靠主题规则继承基础档颜色）", () => {
    const rule = javaTokenRules("light").find((r) => r.token === javaSemanticToken("method.static"));
    expect(rule).toEqual({ token: "nc-java-method.static", fontStyle: "italic" });
    expect(rule).not.toHaveProperty("foreground");
  });

  it("方法和字段各一条，修饰符名按 Monaco 的 `type.modifier` 拼", () => {
    const tokens = javaTokenRules("dark").map((r) => r.token);
    expect(tokens).toEqual(expect.arrayContaining([
      "nc-java-method.static",
      "nc-java-function.static",
      "nc-java-field.static",
    ]));
  });
});
