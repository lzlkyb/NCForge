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

it("组合修饰符保留基础角色颜色", () => {
  for (const theme of ["light", "dark"] as const) {
    const rules = new Map(javaTokenRules(theme).map(rule => [rule.token, rule]));
    const style = (role: string) => rules.get(javaSemanticToken(role));
    expect(style("method-static-deprecated")).toMatchObject({ foreground: style("method")?.foreground, fontStyle: "italic strikethrough" });
    expect(style("field-static")).toMatchObject({ foreground: style("field")?.foreground, fontStyle: "italic" });
    expect(style("constant-static-deprecated")).toMatchObject({ foreground: style("constant")?.foreground, fontStyle: "bold italic strikethrough" });
  }
});
