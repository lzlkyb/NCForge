// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BmfEntry } from "../../lib/bmf";
import type { LinkedProject } from "../../lib/linkedProjects";
import { MetaResourceList } from "./MetaResourceList";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

const project = (name: string, path: string, over: Partial<LinkedProject> = {}): LinkedProject => ({
  name,
  root: path,
  origin: "member",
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

const projects = [
  project("newar", "C:/w/newar"),
  project("EyePortal", "C:/w/EyePortal"),
];

const render = (entries: BmfEntry[], scope = "C:/w/newar") =>
  act(async () => {
    root.render(
      <MetaResourceList
        entries={entries}
        projects={projects}
        root={scope}
        selected={null}
        search=""
        locked={false}
        onSelect={vi.fn()}
      />,
    );
  });

const heads = () => [...host.querySelectorAll<HTMLButtonElement>(".meta-group-head")];

describe("元数据资源清单分组", () => {
  it("按所属工程分组，组序 = 清单序，徽标与树顶工程行同一个函数", async () => {
    await render([
      entry("C:/w/EyePortal/uapbd/METADATA/a.bmf", "a"),
      entry("C:/w/newar/uapbd/METADATA/b.bmf", "b"),
      entry("C:/w/newar/uapbd/METADATA/c.bmf", "c"),
    ]);
    // v2：没有「范围」徽标——两档（无 .classpath / 来路），导入成员 = 工作区
    expect(heads().map((h) => h.textContent)).toEqual(["newar工作区2", "EyePortal工作区1"]);
    expect(heads()[0].querySelector(".wb-project-badge")?.getAttribute("data-tone")).toBe("ws");
    expect(heads()[1].querySelector(".wb-project-badge")?.getAttribute("data-tone")).toBe("ws");
    // title 带工程根：分组头是唯一能看出「这一组属于哪个目录」的地方
    expect(heads()[1].title).toContain("C:/w/EyePortal");
  });

  it("折叠只收当前组，另一组的条目还在", async () => {
    await render([
      entry("C:/w/newar/uapbd/METADATA/b.bmf", "b"),
      entry("C:/w/EyePortal/uapbd/METADATA/a.bmf", "a"),
    ]);
    await act(async () => heads()[0].click());
    expect(heads()[0].getAttribute("aria-expanded")).toBe("false");
    expect(heads()[1].getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelectorAll(".meta-entry")).toHaveLength(1);
  });

  it("搜索时全部展开，空结果不画组头", async () => {
    await render([entry("C:/w/newar/uapbd/METADATA/b.bmf", "b")]);
    await act(async () => {
      root.render(
        <MetaResourceList
          entries={[entry("C:/w/newar/uapbd/METADATA/b.bmf", "b")]}
          projects={projects}
          root="C:/w/newar"
          selected={null}
          search="不存在的组件"
          locked={false}
          onSelect={vi.fn()}
        />,
      );
    });
    expect(heads()).toHaveLength(0);
    expect(host.textContent).toContain("没有匹配的组件");
  });
});
