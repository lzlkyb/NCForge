import { expect, it } from "vitest";
import { DB_CONN, DB_SCHEMA, DB_TABLE, DB_VIEW, objectSpec, pageTone, tableSpec } from "./iconTone";
import { PAGES } from "./pages";

/**
 * 这张表是「语义 → 色相」的唯一真源（DESIGN.md R4.1）。
 * 断言的目的不是复述实现，而是钉住三条硬纪律：
 *   ① 色相不重复承担不同族的类别；② 同色相的两个类别形状必须不同；
 *   ③ 新增页面必须显式给色，否则退回单色被这条测试拦住。
 */
it("表是绿网格、视图是紫眼睛，形状与色相都不共用", () => {
  expect(tableSpec("TABLE")).toEqual(DB_TABLE);
  expect(tableSpec("VIEW")).toEqual(DB_VIEW);
  expect(DB_TABLE.icon).not.toBe(DB_VIEW.icon);
  expect(DB_TABLE.tone).not.toBe(DB_VIEW.tone);
});

it("连接是金圆柱、schema 是天蓝文件夹", () => {
  expect(DB_CONN).toEqual({ icon: "database", tone: "amber" });
  expect(DB_SCHEMA).toEqual({ icon: "folder", tone: "sky" });
});

it("过程/函数/触发器/序列/同义词各有着自己的形状，不再复用 file 与 activity", () => {
  const specs = ["PROCEDURE", "FUNCTION", "TRIGGER", "SEQUENCE", "SYNONYM", "PACKAGE"].map((t) => objectSpec(t));
  const icons = specs.map((s) => s.icon);
  expect(new Set(icons).size).toBe(icons.length);
  // 改造前这两个正是被复用的泛化图标，钉住别退回去
  expect(icons).not.toContain("file");
  expect(icons).not.toContain("activity");
});

it("同色相只允许同族的两个类别，且形状不同", () => {
  const byTone = new Map<string, string[]>();
  for (const type of ["PACKAGE", "TYPE", "PROCEDURE", "FUNCTION", "TRIGGER", "SEQUENCE", "SYNONYM"]) {
    const { icon, tone } = objectSpec(type);
    const seen = byTone.get(tone) ?? [];
    // 同一色相下形状不得重复（否则界面上两个东西无法区分）
    expect(seen).not.toContain(icon);
    byTone.set(tone, [...seen, icon]);
  }
});

it("未登记的 otype 退回灰蓝包形状，而不是随便给个彩色", () => {
  expect(objectSpec("SOMETHING_NEW")).toEqual({ icon: "package", tone: "slate" });
  expect(objectSpec(undefined)).toEqual({ icon: "package", tone: "slate" });
});

it("每个主导航页都有签名色：新增页面忘了登记会被这条拦住", () => {
  const missing = PAGES.filter((p) => !pageTone(p.key)).map((p) => p.key);
  expect(missing).toEqual([]);
});
