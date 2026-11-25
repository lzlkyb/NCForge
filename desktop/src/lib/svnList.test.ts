import { describe, expect, it } from "vitest";
import { mergeStreamedItems, nextSvnUnreviewed, projectNameOf, svnFilterCounts, svnGroupKey, svnProjectSections, svnVisibleGroups, viewCounts } from "./svnList";
import { keyOf, type ChangeItem, type ChangesView } from "./svn";
import type { LinkedProject } from "./linkedProjects";
const item = (name: string, mtimeMs: number, letter: ChangeItem["letter"] = "M"): ChangeItem => ({ root: "C:/work", path: `C:/work/${name}.java`, rel: `${name}.java`, module: "module", mtimeMs, letter, revision: 1, status: "modified", isDir: false, ignored: false });
describe("SVN visible review queue", () => {
  it("uses filtered time order and never jumps into hidden files", () => {
    const [a,b,c] = [item("A",1),item("B",3),item("Other",2)];
    const groups = svnVisibleGroups({ groups: [{ root: "C:/work", module: "module", items: [a,b,c] }], total: 3, shown: 3, ignored: 0 }, "all", ".java", "mtime", false, new Set(), new Set());
    expect(groups[0].items.map(it => it.rel)).toEqual(["B.java","Other.java","A.java"]);
    const filtered = groups[0].items.filter(it => it.path !== c.path);
    expect(nextSvnUnreviewed(filtered,b.path,new Set(),b.path)?.path).toBe(a.path);
    expect(nextSvnUnreviewed(filtered,a.path,new Set([keyOf(b.path)]),a.path)).toBeNull();
  });
  it("separates outdated from never-reviewed files and follows the filtered queue", () => {
    const a = item("A",1), b = item("B",2), c = item("C",3);
    const items = [a,b,c], picked = new Set<string>(), reviewed = new Set<string>();
    const outdated = new Set([keyOf(a.path), keyOf(b.path)]);
    const view = { groups:[{ root: "C:/work", module:"module",items }], total:3, shown:3, ignored:0 };
    const visible = (filter: "outdated" | "unreviewed") =>
      svnVisibleGroups(view,filter,"","path",false,reviewed,picked,outdated).flatMap(group => group.items);
    expect(svnFilterCounts(items,reviewed,picked,outdated)).toMatchObject({outdated:2,unreviewed:1});
    expect(visible("unreviewed")).toEqual([c]);
    expect(nextSvnUnreviewed(visible("outdated"),a.path,reviewed,a.path)).toBe(b);
    reviewed.add(keyOf(a.path));
    expect(visible("outdated")).toEqual([b]);
  });
  it("skips deleted, conflict and already reviewed entries", () => {
    const a = item("A",1), d = item("D",2,"D"), c = item("C",3,"C"), b = item("B",4);
    expect(nextSvnUnreviewed([a,d,c,b],a.path,new Set([keyOf(a.path)]))?.path).toBe(b.path);
  });
});
describe("流式上屏的条目合并", () => {
  const of = (module: string, name: string, ignored = false): ChangeItem =>
    ({ ...item(name, 1), path: `C:/work/${module}/${name}.java`, rel: `${module}/${name}.java`, module, ignored });
  const view = (groups: ChangesView["groups"]): ChangesView => ({ groups, ...viewCounts(groups) });
  it("同模块追加、新模块建组，计数立刻跟上", () => {
    const first = view([{ root: "C:/work", module: "pu", items: [of("pu", "A")] }]);
    const merged = mergeStreamedItems(first, [of("pu", "B")]);
    expect(merged.groups.map(g => g.module)).toEqual(["pu"]);
    expect(merged.groups[0].items.map(it => it.rel)).toEqual(["pu/A.java", "pu/B.java"]);
    expect(merged).toMatchObject({ total: 2, shown: 2, ignored: 0 });
    const more = mergeStreamedItems(merged, [of("ic", "C"), of("pu", "D")]);
    expect(more.groups.map(g => g.module)).toEqual(["pu", "ic"]);
    expect(more.groups[0].items).toHaveLength(3);
    expect(more).toMatchObject({ total: 4, shown: 4 });
  });
  it("计数口径与后端一致：构建产物计入 total 不计入 shown", () => {
    const merged = mergeStreamedItems(view([]), [of("out", "A.class", true), of("pu", "B")]);
    expect(merged).toMatchObject({ total: 2, shown: 1, ignored: 1 });
  });
  it("同路径后者替换前者：根层与模块层重复报的目录只留一行", () => {
    const dir = of("pu", "pu", false);
    const seeded = mergeStreamedItems(view([]), [of("pu", "A"), dir]);
    const again = mergeStreamedItems(seeded, [{ ...dir, revision: 99 }]);
    expect(again.groups[0].items).toHaveLength(2);
    expect(again.groups[0].items.find(it => it.path === dir.path)?.revision).toBe(99);
    // 增量刷新：先种缓存清单，脏模块的新条目盖掉同一路径的旧条目
    const stale = of("pu", "A");
    const fresh = { ...stale, revision: 42 };
    const after = mergeStreamedItems(view([{ root: "C:/work", module: "pu", items: [stale] }]), [fresh]);
    expect(after.groups[0].items).toHaveLength(1);
    expect(after.groups[0].items[0].revision).toBe(42);
  });
  it("同名录目不同工程是两组：流式合并按根+模块定位", () => {
    // 两个工程都有 hotspot 模块，只按模块会并成一组，界面分不清是谁的改动
    const other = { ...of("pu", "A"), root: "C:/aim", path: "C:/aim/pu/A.java", rel: "pu/A.java" };
    const merged = mergeStreamedItems(view([{ root: "C:/work", module: "pu", items: [of("pu", "A")] }]), [other]);
    expect(merged.groups).toHaveLength(2);
    expect(merged.groups.map(g => `${g.root}/${g.module}`)).toEqual(["C:/work/pu", "C:/aim/pu"]);
    expect(merged).toMatchObject({ total: 2, shown: 2 });
  });
  it("不改动传入的 view（React 状态下每次合并都必须是新对象）", () => {
    const base = view([{ root: "C:/work", module: "pu", items: [of("pu", "A")] }]);
    const snapshot = JSON.stringify(base);
    mergeStreamedItems(base, [of("pu", "B")]);
    expect(JSON.stringify(base)).toBe(snapshot);
  });
});
describe("按工程分段与组键（F9）", () => {
  const project = (name: string, root: string): LinkedProject => ({ name, root, origin: "member", depth: 0, exported: false, classDirs: [], disabled: false, hasClasspath: true });
  const group = (root: string, module: string, names: string[]) => ({ root, module, items: names.map(name => ({ ...item(name, 1), root, path: `${root}/${module}/${name}.java`, rel: `${module}/${name}.java`, module })) });
  it("同名录目不同工程是两把钥匙：折叠态与 React key 都不串", () => {
    expect(svnGroupKey({ root: "C:/work", module: "pu" })).toBe(svnGroupKey({ root: "c:\\WORK", module: "pu" }));
    expect(svnGroupKey({ root: "C:/work", module: "pu" })).not.toBe(svnGroupKey({ root: "C:/aim", module: "pu" }));
    expect(svnGroupKey({ root: "C:/work", module: "pu" })).not.toBe(svnGroupKey({ root: "C:/work", module: "ic" }));
  });
  it("按根分段且保持首次出现序；组没带 root 也不撞崩", () => {
    const sections = svnProjectSections([
      group("C:/work", "pu", ["A"]),
      group("C:/aim", "pu", ["B"]),
      group("C:/work", "ic", ["C"]),
      { root: undefined as never, module: "pu", items: [] },
    ]);
    expect(sections.map(s => s.root)).toEqual(["C:/work", "C:/aim", undefined]);
    expect(sections[0].groups.map(g => g.module)).toEqual(["pu", "ic"]);
    expect(sections[1].groups.map(g => g.module)).toEqual(["pu"]);
  });
  it("工程名按根精确匹配；匹配不到退目录名（刚移出清单的工程）", () => {
    const nameOf = projectNameOf([project("主工程", "C:/work"), project("portal", "C:/aim")]);
    expect(nameOf("C:/work")).toBe("主工程");
    expect(nameOf("c:\\WORK")).toBe("主工程");
    expect(nameOf("C:/aim")).toBe("portal");
    expect(nameOf("C:/gone/module-x")).toBe("module-x");
  });
});
