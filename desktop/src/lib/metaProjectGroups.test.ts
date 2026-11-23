import { describe, expect, it } from "vitest";
import type { BmfEntry } from "./bmf";
import type { LinkedProject } from "./linkedProjects";
import { metaGroupBadge, metaProjectGroups } from "./metaProjectGroups";

const project = (name: string, root: string, over: Partial<LinkedProject> = {}): LinkedProject => ({
  name,
  root,
  origin: "workspace",
  depth: 0,
  exported: false,
  classDirs: [],
  disabled: false,
  hasClasspath: true,
  ...over,
});

const entry = (path: string, name: string): BmfEntry => ({
  path,
  module: "uapbd",
  origin: "工作区",
  name,
  displayName: `${name}组件`,
  namespace: "uapbd",
  version: 1,
  entityCount: 1,
  attrCount: 2,
  enumCount: 0,
  size: 10,
  mtimeMs: 0,
  error: null,
});

describe("元数据分组", () => {
  const projects = [
    project("newar", "C:/w/newar"),
    project("EyePortal", "C:/w/EyePortal"),
    project("pm", "C:/w/pm"),
    project("db", "C:/w/db", { hasClasspath: false }),
  ];

  it("按所属工程分组，范围工程第一，其余跟清单顺序", () => {
    const groups = metaProjectGroups(
      [entry("C:/w/EyePortal/uapbd/METADATA/a.bmf", "a"), entry("C:/w/newar/uapbd/METADATA/b.bmf", "b"), entry("C:/w/pm/uapbd/METADATA/c.bmf", "c")],
      projects,
      "C:/w/newar",
    );
    expect(groups.map((g) => g.name)).toEqual(["newar", "EyePortal", "pm", "db"]);
    expect(groups.map((g) => g.scope)).toEqual([true, false, false, false]);
    expect(groups.map((g) => g.entries.length)).toEqual([1, 1, 1, 0]);
    // 「0」的工程照显示（设计稿 §7）：不假装有数据，也不把空工程藏起来
    expect(groups[3].badge).toEqual({ text: "无 .classpath", tone: "nocp" });
  });

  it("未知归属落到范围工程组，不单独开「未知」组", () => {
    const groups = metaProjectGroups(
      [entry("C:/w/newar/uapbd/METADATA/b.bmf", "b"), entry("D:/elsewhere/x.bmf", "x")],
      projects,
      "C:/w/newar",
    );
    // 仍是四个工程组，不是「newar + 未知」两个
    expect(groups.map((g) => g.name)).toEqual(["newar", "EyePortal", "pm", "db"]);
    expect(groups[0].scope).toBe(true);
    expect(groups[0].entries.map((e) => e.name)).toEqual(["b", "x"]);
    expect(groups.slice(1).every((g) => g.entries.length === 0)).toBe(true);
  });

  it("清单还没读出来时全部落在范围组，名字取目录名", () => {
    const groups = metaProjectGroups([entry("C:/w/newar/uapbd/METADATA/b.bmf", "b")], [], "C:/w/newar");
    expect(groups).toHaveLength(1);
    expect(groups[0].name).toBe("newar");
    expect(groups[0].path).toBe("C:/w/newar");
    // 兜底组不该和清单里的范围工程重名：清单里有就复用，不另造一个
    const withList = metaProjectGroups([entry("C:/w/newar/uapbd/METADATA/b.bmf", "b")], projects, "C:/w/newar");
    expect(withList.filter((g) => g.scope)).toHaveLength(1);
  });

  it("没有条目时不给兜底组，空态消息才出得来", () => {
    expect(metaProjectGroups([], [], "C:/w/newar")).toEqual([]);
    expect(metaProjectGroups([], [], null)).toEqual([]);
  });

  it("范围工程带「范围」徽标，其余同工程行四档", () => {
    expect(metaGroupBadge(projects[0], true)).toEqual({ text: "范围" });
    expect(metaGroupBadge(projects[1], false)).toEqual({ text: "工作区", tone: "ws" });
    expect(metaGroupBadge(projects[3], false)).toEqual({ text: "无 .classpath", tone: "nocp" });
    expect(metaGroupBadge(project("dep", "C:/w/dep", { origin: "classpath" }), false)).toEqual({ text: "依赖" });
    expect(metaGroupBadge(project("off", "C:/w/off", { disabled: true }), false)).toEqual({ text: "已停用", tone: "off" });
    expect(metaGroupBadge(undefined, false)).toBeNull();
  });

  it("组内按组件名排序，与输入顺序无关", () => {
    const groups = metaProjectGroups(
      [entry("C:/w/newar/uapbd/METADATA/z.bmf", "z"), entry("C:/w/newar/uapbd/METADATA/a.bmf", "a")],
      projects,
      "C:/w/newar",
    );
    expect(groups[0].entries.map((e) => e.name)).toEqual(["a", "z"]);
  });

  it("没有工作区时也给出一个组，不抛错", () => {
    const groups = metaProjectGroups([entry("C:/w/newar/uapbd/METADATA/b.bmf", "b")], [], null);
    expect(groups).toHaveLength(1);
    expect(groups[0].name).toBe("工作区");
    expect(groups[0].path).toBeNull();
  });
});
