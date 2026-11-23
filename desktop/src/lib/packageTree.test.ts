import { describe, expect, it } from "vitest";
import type { DirItem } from "./workspace";
import type { TreeDirState } from "./workspaceSession";
import { packageChildren, packageDepthOffset, sourceForPath, type PackageRoots } from "./packageTree";

const dir = (name: string): DirItem => ({ name, isDir: true, size: 0 });
const file = (name: string): DirItem => ({ name, isDir: false, size: 1 });
const ok = (items: DirItem[]): TreeDirState => ({ status: "ok", items });
const names = (children: ReturnType<typeof packageChildren>) => children.map(child => child.label ?? child.item.name);

const ROOT = "C:\\w";
const MODULE = "C:\\w\\pu";
const SRC = "C:\\w\\pu\\src";

describe("packageChildren", () => {
  it("工程根把源码根平铺成行：这才是「包视图」与「文件视图」肉眼可见的区别", () => {
    const roots: PackageRoots = new Map([[ROOT, [`${SRC}\\public`, `${SRC}\\private`]]]);
    const children = packageChildren(ROOT, [dir("pu"), file("manifest.xml")], { hoist: false, dirs: {} }, roots);
    // 含源码根的模块目录不占行（留着只会在展开时变成空壳）
    expect(names(children)).toEqual(["pu/src/public", "pu/src/private", "manifest.xml"]);
    expect(children[0].kind).toBe("source");
    // `dir` 是真实父目录：渲染据此还原出 `pu\src\public` 这个路径
    expect(children[0].dir).toBe(SRC);
    expect(children[0].item.name).toBe("public");
  });

  it("含源码根的目录都不占行（`pu` / `pu/src` 不再展开成空壳）", () => {
    const roots: PackageRoots = new Map([[ROOT, [`${SRC}\\public`, `${SRC}\\private`, `${MODULE}\\resources`]]]);
    const items = [dir("src"), dir("resources"), dir("classes")];
    const children = packageChildren(MODULE, items, { hoist: false, dirs: { [MODULE]: ok(items) } }, roots);
    // src 是包装层、resources 本身是源码根，两者都已在工程根平铺
    expect(names(children)).toEqual(["classes"]);
  });

  it("没有源码根的工程照旧显示目录（不能把整棵树清空）", () => {
    const roots: PackageRoots = new Map([[ROOT, []]]);
    const items = [dir("lib"), file("pom.xml")];
    expect(names(packageChildren(ROOT, items, { hoist: false, dirs: {} }, roots))).toEqual(["lib", "pom.xml"]);
  });

  it("源码根本身按包索引摊平：包与直接文件，不重复列子目录", () => {
    const roots: PackageRoots = new Map([[ROOT, [SRC]]]);
    const indexes = new Map([[SRC, [{ relative: "a/b", isPackage: true }]]]);
    const items = [dir("a"), file("C.java")];
    const children = packageChildren(SRC, items, { hoist: false, dirs: {} }, roots, indexes);
    expect(names(children)).toEqual(["a.b", "C.java"]);
    expect(children[0].kind).toBe("package");
  });

  it("包目录只显示直接文件：子包已在源码根那一层并列显示", () => {
    const roots: PackageRoots = new Map([[ROOT, [SRC]]]);
    const indexes = new Map([[SRC, [{ relative: "a/b", isPackage: true }]]]);
    const pkg = `${SRC}\\a\\b`;
    const items = [dir("sub"), file("X.java")];
    const children = packageChildren(pkg, items, { hoist: false, dirs: {} }, roots, indexes);
    expect(names(children)).toEqual(["X.java"]);
  });

  it("包索引还没到时不铺开这一层（否则会先画成嵌套目录再跳成平铺的包）", () => {
    const roots: PackageRoots = new Map([[ROOT, [SRC]]]);
    const items = [dir("a"), file("C.java")];
    // 索引表里还没有这个源码根：返回空，由 TreeRows 显示「正在整理包列表…」
    expect(packageChildren(SRC, items, { hoist: false, dirs: {} }, roots, new Map())).toEqual([]);
    // 而「扫描过但失败」（null）是另一回事：回落真实目录
    expect(names(packageChildren(SRC, items, { hoist: false, dirs: {} }, roots, new Map([[SRC, null]])))).toEqual(["a", "C.java"]);
  });

  it("包索引读取失败时回落到真实目录（不能只剩一行错误）", () => {
    const roots: PackageRoots = new Map([[ROOT, [SRC]]]);
    const indexes = new Map([[SRC, null]]);
    const items = [dir("a"), file("C.java")];
    const children = packageChildren(SRC, items, { hoist: false, dirs: {} }, roots, indexes);
    expect(names(children)).toEqual(["a", "C.java"]);
  });

  it("NC 结构视图不再影响包视图：源码根已经在工程根摊开，模块层不重复列", () => {
    const roots: PackageRoots = new Map([[ROOT, [`${SRC}\\public`, `${SRC}\\private`, `${MODULE}\\resources`]]]);
    const items = [dir("src"), dir("resources")];
    const dirs = { [`${MODULE}\\src`]: ok([dir("public"), dir("private")]) };
    expect(packageChildren(MODULE, items, { hoist: true, dirs }, roots)).toEqual([]);
  });

  it("源码根识别只看路径归属", () => {
    const roots: PackageRoots = new Map([[ROOT, [SRC, `${MODULE}\\resources`]]]);
    expect(sourceForPath(roots, `${SRC}\\a\\A.java`)).toBe(SRC);
    // resources 不是 Java 源码根
    expect(sourceForPath(roots, `${MODULE}\\resources\\a.properties`)).toBeUndefined();
  });
});

describe("packageDepthOffset", () => {
  it("包平铺后只减包投影的层数", () => {
    const roots: PackageRoots = new Map([[ROOT, [SRC]]]);
    const indexes = new Map([[SRC, [{ relative: "nccloud/itf", isPackage: true }]]]);
    expect(packageDepthOffset(roots, `${SRC}\\nccloud\\itf\\F.java`, indexes)).toBe(-1);
  });

  it("源码根自己被平铺到工程根下：显示层级恒为 1", () => {
    const roots: PackageRoots = new Map([[ROOT, [SRC]]]);
    // C:\w\pu\src 的真实层级是 2，显示在工程根的第 1 层
    expect(packageDepthOffset(roots, SRC)).toBe(-1);
  });
});
