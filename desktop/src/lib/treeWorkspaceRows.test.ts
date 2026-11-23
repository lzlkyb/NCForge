import { describe, expect, it } from "vitest";
import { workspaceRows } from "./treeWorkspaceRows";
import type { LinkedProject } from "./linkedProjects";

const project = (
  name: string,
  root: string | null,
  origin: LinkedProject["origin"] = "workspace",
): LinkedProject => ({
  name,
  root,
  origin,
  depth: 0,
  exported: false,
  classDirs: [],
  disabled: false,
  hasClasspath: true,
});

describe("workspaceRows", () => {
  it("保序 + 按工程根去重（大小写 / 分隔符 / 尾斜杠不算两个）", () => {
    const list = [
      project("newar", "C:\\w\\aier\\newar"),
      project("EyePortal", "C:\\w\\aier\\EyePortal"),
      project("NEWAR-again", "c:/w/aier/newar/"),
    ];
    expect(workspaceRows(list, "C:\\w\\aier\\newar").map((p) => p.name)).toEqual([
      "newar",
      "EyePortal",
    ]);
  });

  it("主工程强制第一（闭包顺序里它在中间也要挪）", () => {
    const list = [
      project("EyePortal", "C:\\w\\aier\\EyePortal"),
      project("newar", "C:\\w\\aier\\newar", "primary"),
      project("pm", "C:\\w\\aier\\pm"),
    ];
    expect(workspaceRows(list, "C:\\w\\aier\\newar").map((p) => p.name)).toEqual([
      "newar",
      "EyePortal",
      "pm",
    ]);
  });

  it("丢掉 root 为 null 的条目（目录不在盘上，展开只会报错）", () => {
    const list = [project("newar", "C:\\w\\aier\\newar", "primary"), project("bad", null)];
    expect(workspaceRows(list, "C:\\w\\aier\\newar").map((p) => p.name)).toEqual(["newar"]);
  });

  it("主工程不在列表里时补一行（后端兜底漏了也不能让树顶没有当前工程）", () => {
    const rows = workspaceRows([project("pm", "C:\\w\\aier\\pm")], "C:\\w\\aier\\newar");
    expect(rows.map((p) => p.name)).toEqual(["newar", "pm"]);
    expect(rows[0].root).toBe("C:\\w\\aier\\newar");
    expect(rows[0].origin).toBe("primary");
  });

  it("空输入也要有当前工程一行", () => {
    const rows = workspaceRows([], "C:\\w\\aier\\newar");
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe("newar");
  });

  it("root 为空串时原样返回过滤后的列表（尚未选择工作区）", () => {
    const list = [project("pm", "C:\\w\\aier\\pm")];
    expect(workspaceRows(list, "")).toEqual(list);
  });
});
