import { describe, expect, it } from "vitest";
import { pathKey, svnCountParts, svnStatusCounts, treeSvnIndex } from "./treeSvn";
import type { ChangeItem } from "./svn";

const item = (path: string, patch: Partial<ChangeItem> = {}): ChangeItem => ({ root: "C:/Work/NC", path, letter: "M", isDir: false, ignored: false, rel: path, module: "ic", revision: 1, status: "modified", ...patch });

describe("file-tree SVN status", () => {
  it("规范路径、按目录汇总，并排除相邻工作区与忽略项", () => {
    const result = treeSvnIndex("C:\\Work\\NC", [item("c:/work/nc/ic/A.java"), item("C:/WORK/NC/ic/A.java"), item("C:/work/nc-other/B.java"), item("C:/work/nc/ic/out/A.class", { ignored: true })]);
    expect(result.files.size).toBe(1);
    expect(result.files.get("c:/work/nc/ic/a.java")).toBe("M");
    expect(result.directories.get("c:/work/nc/ic")?.total).toBe(1);
    expect(result.directories.get("c:/work/nc")?.total).toBe(1);
  });

  it("扫描到空结果时清掉徽章", () => {
    expect(treeSvnIndex("C:/nc", []).files.size).toBe(0);
  });

  it("本层与合计分开记：N1 total = own + Σ(子目录 total)", () => {
    const { directories } = treeSvnIndex("C:/nc", [
      item("C:/nc/a/A.java"),
      item("C:/nc/a/B.java"),
      item("C:/nc/a/deep/C.java"),
      item("C:/nc/D.java"),
    ]);
    const root = directories.get("c:/nc")!;
    const a = directories.get("c:/nc/a")!;
    const deep = directories.get("c:/nc/a/deep")!;
    expect(root).toMatchObject({ total: 4, own: 1 });
    expect(a).toMatchObject({ total: 3, own: 2 });
    expect(deep).toMatchObject({ total: 1, own: 1 });
    // 不变量：只看直接子目录（root 的可见子行）
    expect(root.total).toBe(root.own + a.total);
    expect(a.total).toBe(a.own + deep.total);
  });

  it("状态分解与最严重状态：冲突压过修改", () => {
    const { directories } = treeSvnIndex("C:/nc", [
      item("C:/nc/x/A.java", { letter: "M" }),
      item("C:/nc/x/B.java", { letter: "A" }),
      item("C:/nc/x/C.java", { letter: "C" }),
      item("C:/nc/x/D.java", { letter: "C" }),
    ]);
    const x = directories.get("c:/nc/x")!;
    expect(x.byStatus).toEqual({ M: 1, A: 1, C: 2 });
    expect(x.worst).toBe("C");
  });

  it("底部条口径：改动总数 + 冲突/新增，未修改时明确说无改动", () => {
    const counts = svnStatusCounts(new Map([["a", "M"], ["b", "C"], ["c", "C"], ["d", "A"]]));
    expect(svnCountParts(counts)).toBe("改动 4 · 冲突 2 · 新增 1");
    expect(svnCountParts(svnStatusCounts(new Map()))).toBe("无本地改动");
  });

  it("路径键归一大小写与分隔符", () => {
    expect(pathKey("C:\\W\\NC\\")).toBe("c:/w/nc");
  });
});
