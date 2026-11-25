import { describe, expect, it } from "vitest";
import { workspaceRows } from "./treeWorkspaceRows";
import type { LinkedProject } from "./linkedProjects";

const project = (
  name: string,
  root: string | null,
  origin: LinkedProject["origin"] = "member",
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
      project("newar", "C:\\w\\aier\\newar", "primary"),
      project("EyePortal", "C:\\w\\aier\\EyePortal"),
      project("NEWAR-again", "c:/w/aier/newar/"),
    ];
    expect(workspaceRows(list).map((p) => p.name)).toEqual(["newar", "EyePortal"]);
  });

  it("v2 不重排：主工程在中间就留在中间（顺序 = 后端 merge 序）", () => {
    const list = [
      project("EyePortal", "C:\\w\\aier\\EyePortal"),
      project("newar", "C:\\w\\aier\\newar", "primary"),
      project("pm", "C:\\w\\aier\\pm"),
    ];
    expect(workspaceRows(list).map((p) => p.name)).toEqual(["EyePortal", "newar", "pm"]);
  });

  it("丢掉 root 为 null 的条目（目录不在盘上，展开只会报错）", () => {
    const list = [project("newar", "C:\\w\\aier\\newar", "primary"), project("bad", null)];
    expect(workspaceRows(list).map((p) => p.name)).toEqual(["newar"]);
  });

  it("不再补主工程兜底行：后端 merge ③ 已保证恒在，前端合成行是把身份偷运回来", () => {
    const rows = workspaceRows([project("pm", "C:\\w\\aier\\pm")]);
    expect(rows.map((p) => p.name)).toEqual(["pm"]);
  });

  it("空输入返回空（导入入口由 TreeHeader / 树顶常驻按钮负责）", () => {
    expect(workspaceRows([])).toEqual([]);
  });
});
