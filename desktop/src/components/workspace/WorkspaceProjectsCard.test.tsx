// @vitest-environment jsdom
/**
 * 「工作区工程」管理卡：设置页卡 + 元数据页窄条。
 *
 * 盯四件「看着能用、其实没接上」的事：
 * ① 卡里显示的清单 = `workspace_projects`（树顶行同一份），不是 `.classpath` 闭包——
 *    newar 闭包里只有它自己，少了这份导入的 EyePortal 全丢；
 * ② 「管理…」开的是同一个导入弹框 store（树顶菜单共用那一份），不是页面自己的 state；
 * ③ 磁盘上找不到的工程（`root: null`）不占行——与树顶过滤同口径；
 * ④ 徽标与树顶工程行共用 `projectBadgeOf`（无 .classpath / 来路两档）。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceProjectsCard } from "./WorkspaceProjectsCard";
import { closeImportDialog, useImportDialog } from "../../lib/projectImport";
import { invalidateTreeProjects } from "../../hooks/useTreeProjects";
import { setSession } from "../../lib/workspaceSession";
import type { LinkedProject } from "../../lib/linkedProjects";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("../../lib/tauri", () => ({ invoke: mocks.invoke }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROOT = "C:\\w\\newar";

const project = (name: string, path: string | null, extra: Partial<LinkedProject> = {}): LinkedProject => ({
  name, root: path, origin: "member", depth: 0, exported: false,
  classDirs: [], disabled: false, hasClasspath: true, ...extra,
});

/** 弹框 store 的探针：点「管理…」后它该翻成 open（与树顶菜单同一份 state）。 */
function DialogProbe() {
  const { open } = useImportDialog();
  return <span data-dialog>{open ? "open" : "closed"}</span>;
}

let host: HTMLDivElement, root: Root;

beforeEach(() => {
  mocks.invoke.mockReset();
  // 30s TTL 缓存是模块级的：不清的话上一个用例的清单会漏到下一个用例里
  invalidateTreeProjects();
  setSession({ root: ROOT });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  closeImportDialog();
});

const render = async (ui: React.ReactNode) => {
  await act(async () => { root.render(ui); });
};

describe("工作区工程管理卡", () => {
  it("卡里显示的清单 = workspace_projects（树顶同一份），闭包里没有的导入工程也在", async () => {
    mocks.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "tree_projects") return [project("newar", ROOT, { origin: "primary" })];
      if (cmd === "workspace_projects") return [
        project("newar", ROOT, { origin: "primary" }),
        project("EyePortal", "C:\\w\\EyePortal"),
        project("pm", "C:\\w\\pm"),
      ];
      throw new Error(`unexpected command: ${cmd}`);
    });
    await render(<><WorkspaceProjectsCard /><DialogProbe /></>);
    expect([...host.querySelectorAll(".wsp-row-name")].map((n) => n.textContent)).toEqual(["newar", "EyePortal", "pm"]);
    expect(host.querySelector(".wsp-count")?.textContent).toBe("3 个工程");
    // 徽标与树顶工程行同一函数：member（显式导入）=「工作区」，闭包/主工程来路 =「依赖」，
    // 没有「主工程 / 范围」专属档（FileTree.test.tsx 已钉同构语义）
    expect([...host.querySelectorAll(".wsp-row .wb-project-badge")].map((b) => b.textContent))
      .toEqual(["依赖", "工作区", "工作区"]);
  });

  it("磁盘上找不到的工程不占行（root: null），与树顶过滤同口径", async () => {
    mocks.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "tree_projects") return [project("newar", ROOT, { origin: "primary" })];
      if (cmd === "workspace_projects") return [
        project("newar", ROOT, { origin: "primary" }),
        project("ghost", null),
      ];
      throw new Error(`unexpected command: ${cmd}`);
    });
    await render(<WorkspaceProjectsCard />);
    expect([...host.querySelectorAll(".wsp-row-name")].map((n) => n.textContent)).toEqual(["newar"]);
    expect(host.querySelector(".wsp-count")?.textContent).toBe("1 个工程");
  });

  it("徽标两档：无 .classpath 优先于来路", async () => {
    mocks.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "tree_projects") return [project("newar", ROOT, { origin: "primary" })];
      if (cmd === "workspace_projects") return [
        project("newar", ROOT, { origin: "primary" }),
        project("nocpprj", "C:\\w\\nocpprj", { hasClasspath: false }),
      ];
      throw new Error(`unexpected command: ${cmd}`);
    });
    await render(<WorkspaceProjectsCard />);
    const badges = [...host.querySelectorAll(".wsp-row")].map((r) => r.querySelector(".wb-project-badge")?.textContent);
    expect(badges).toEqual(["依赖", "无 .classpath"]);
  });

  it("「管理…」开的是导入弹框 store（树顶菜单共用那一份）", async () => {
    mocks.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "tree_projects") return [project("newar", ROOT, { origin: "primary" })];
      if (cmd === "workspace_projects") return [project("newar", ROOT, { origin: "primary" })];
      throw new Error(`unexpected command: ${cmd}`);
    });
    await render(<><WorkspaceProjectsCard /><DialogProbe /></>);
    expect(host.querySelector("[data-dialog]")?.textContent).toBe("closed");
    await act(async () => { host.querySelector<HTMLButtonElement>("button.srow-control, .wsp-head button")!.click(); });
    expect(host.querySelector("[data-dialog]")?.textContent).toBe("open");
  });

  it("清单读取失败：卡内明说，不假装空清单", async () => {
    mocks.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "tree_projects") return null;
      if (cmd === "workspace_projects") return null;
      throw new Error(`unexpected command: ${cmd}`);
    });
    await render(<WorkspaceProjectsCard />);
    expect(host.querySelector(".wsp-error")?.textContent).toContain("读取失败");
    expect(host.querySelector(".wsp-list")).toBeNull();
  });

  it("元数据页窄条：只给个数与入口，不开第二套弹框", async () => {
    mocks.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "tree_projects") return [project("newar", ROOT, { origin: "primary" })];
      if (cmd === "workspace_projects") return [
        project("newar", ROOT, { origin: "primary" }),
        project("EyePortal", "C:\\w\\EyePortal"),
      ];
      throw new Error(`unexpected command: ${cmd}`);
    });
    await render(<><WorkspaceProjectsCard variant="strip" /><DialogProbe /></>);
    expect(host.querySelector(".wsp-strip-label")?.textContent).toBe("工作区工程");
    expect(host.querySelector(".wsp-strip-count")?.textContent).toBe("2");
    expect(host.querySelector(".wsp-list")).toBeNull();
    await act(async () => { host.querySelector<HTMLButtonElement>(".wsp-strip-manage")!.click(); });
    expect(host.querySelector("[data-dialog]")?.textContent).toBe("open");
  });
});
