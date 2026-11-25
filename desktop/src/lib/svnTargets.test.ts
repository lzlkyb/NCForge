import { beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ projects: vi.fn() }));
vi.mock("./treeProjects", () => ({ workspaceProjects: () => h.projects() }));
import { assertSvnTarget, groupBySvnRoot, resetSvnTargetRoots, svnRootIndex, svnTargetRoots, SvnTargetGoneError, SvnTargetUnknownError } from "./svnTargets";
import type { ChangeItem } from "./svn";
const item = (root: string, path: string): ChangeItem => ({ root, path, rel: path.split("/").pop() ?? "a.java", module: "a", letter: "M", status: "M", revision: 1, isDir: false, ignored: false });

beforeEach(() => { h.projects.mockReset(); resetSvnTargetRoots(); });

describe("归属根索引与分组", () => {
  it("同名录目按各自 root 归属，取不到回退 fallback", () => {
    const rootOf = svnRootIndex([item("C:/w/a", "C:/w/a/pu/X.java"), item("D:/w/b", "D:/w/b/pu/X.java")], "C:/fallback");
    expect(rootOf("C:/w/a/pu/X.java")).toBe("C:/w/a");
    expect(rootOf("D:/w/b/pu/X.java")).toBe("D:/w/b");
    expect(rootOf("E:/elsewhere/X.java")).toBe("C:/fallback");
    // 比较忽略大小写与斜杠（Windows 路径）
    expect(rootOf("c:/W/a/pu/x.java")).toBe("C:/w/a");
  });
  it("按归属根分组且保持首次出现顺序", () => {
    const groups = groupBySvnRoot(["C:/a/1.java", "D:/b/2.java", "C:/a/3.java"], path => path.startsWith("C:") ? "C:/a" : "D:/b");
    expect(groups).toEqual([{ root: "C:/a", paths: ["C:/a/1.java", "C:/a/3.java"] }, { root: "D:/b", paths: ["D:/b/2.java"] }]);
  });
});

describe("目标根判据（导入清单）", () => {
  it("根在清单里就放行，大小写不一致也算在", async () => {
    h.projects.mockResolvedValue([{ root: "C:/Work/NC" }, { root: null }]);
    await expect(assertSvnTarget("c:/work/nc")).resolves.toBeUndefined();
  });
  it("根不在清单里抛 Gone（调用方据此静默收手）", async () => {
    h.projects.mockResolvedValue([{ root: "C:/Work/NC" }]);
    await expect(assertSvnTarget("D:/other")).rejects.toBeInstanceOf(SvnTargetGoneError);
  });
  it("清单取不到（异常 / 非数组）抛 Unknown，绝不猜『应该在』", async () => {
    h.projects.mockRejectedValueOnce(new Error("桥没起来"));
    await expect(assertSvnTarget("C:/Work/NC")).rejects.toBeInstanceOf(SvnTargetUnknownError);
    h.projects.mockResolvedValueOnce(null);
    await expect(assertSvnTarget("C:/Work/NC")).rejects.toBeInstanceOf(SvnTargetUnknownError);
  });
  it("4 秒缓存：连判几次只发一次 IPC，reset 后立刻重新读", async () => {
    h.projects.mockResolvedValue([{ root: "C:/a" }]);
    await svnTargetRoots(); await svnTargetRoots();
    expect(h.projects).toHaveBeenCalledOnce();
    resetSvnTargetRoots();
    await svnTargetRoots();
    expect(h.projects).toHaveBeenCalledTimes(2);
  });
  it("取不到清单不写缓存：稍后重试能看到新清单", async () => {
    h.projects.mockRejectedValueOnce(new Error("boom"));
    expect(await svnTargetRoots()).toBeNull();
    h.projects.mockResolvedValueOnce([{ root: "C:/a" }]);
    expect(await svnTargetRoots()).toEqual(["C:/a"]);
    expect(h.projects).toHaveBeenCalledTimes(2);
  });
});
