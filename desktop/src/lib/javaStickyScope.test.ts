// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { stickyJavaScope } from "./javaStickyScope";
import type { FlatSymbol } from "./symbols";

// 只测纯函数，但模块链会经 `documentOutlineModel → editorStore → monacoSetup` 拉进整个 Monaco
vi.mock("./monacoSetup", () => ({ monaco: { Range: class {} } }));

const sym = (name: string, kind: number, line: number, endLine: number, depth: number): FlatSymbol =>
  ({ name, kind, container: "", line, column: 1, startLine: line, endLine, depth });

describe("粘性作用域", () => {
  const klass = sym("Demo", 5, 1, 100, 0);
  const method = sym("run", 6, 10, 40, 1);

  it("类里滚到方法中部：钉「类 → 方法」两行，外层在前", () => {
    expect(stickyJavaScope([klass, method], 20).map((s) => s.name)).toEqual(["Demo", "run"]);
  });

  it("光标停在方法签名行时只钉类（方法本身还在视野里，不用再占一行）", () => {
    expect(stickyJavaScope([klass, method], 10).map((s) => s.name)).toEqual(["Demo"]);
  });

  it("内部类里再一层方法：三行全给，超过三层从最外层截断", () => {
    const inner = sym("Inner", 5, 50, 90, 1);
    const deep = sym("outer", 6, 60, 80, 2);
    const deeper = sym("inner", 6, 70, 75, 3);
    const chain = stickyJavaScope([klass, inner, deep, deeper], 72).map((s) => s.name);
    expect(chain).toEqual(["Inner", "outer", "inner"]);
  });

  it("同层重叠时取跨度最小的那个（最贴近光标）", () => {
    const wide = sym("wide", 6, 1, 200, 1);
    const tight = sym("tight", 6, 5, 50, 1);
    expect(stickyJavaScope([wide, tight], 20).map((s) => s.name)).toEqual(["tight"]);
  });

  it("字段/局部变量这类符号不上墙（只认容器与方法）", () => {
    const field = sym("count", 8, 5, 5, 1);
    expect(stickyJavaScope([klass, field], 6).map((s) => s.name)).toEqual(["Demo"]);
  });
});
