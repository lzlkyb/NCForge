// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { EMPTY_DRAFT, PATCH_RESCAN_REQUIRED, type PatchItem, type PatchScan } from "../../lib/patch";
import { PatchWorkspace } from "./PatchWorkspace";

const mocks = vi.hoisted(() => ({ refresh: vi.fn(), build: vi.fn(), scannedAt: 1 }));
vi.mock("../../lib/workspaceSession", async original => ({
  ...await original<object>(), useWorkspaceRoot: () => "D:/workspace",
}));
vi.mock("../../hooks/usePatchScan", () => ({
  usePatchScan: () => ({
    defaults: { data: null }, changes: {}, candidates: [], deleted: [],
    scan: { data: scanData, dataUpdatedAt: mocks.scannedAt },
    refresh: mocks.refresh,
  }),
}));
vi.mock("../../hooks/usePatchBuild", () => ({
  usePatchBuild: () => ({
    desc: "库存修复", draft: EMPTY_DRAFT, dir: "D:/patch", sqls: ["D:/ddl/update.sql"],
    zipName: "库存修复_20261210.zip", doBuild: mocks.build,
  }),
}));
vi.mock("../patch/PatchHealth", () => ({ PatchHealth: () => null }));
vi.mock("../patch/OutRootField", () => ({ OutRootField: () => null }));
vi.mock("../../hooks/useReleaseConnector", () => ({
  useReleaseConnector: () => ({
    envs: null, wait: { wait: null, cancel: () => {}, dismiss: () => {} },
    submitZip: null, setSubmitZip: () => {}, recentEnv: "", setRecentEnv: () => {},
  }),
}));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function java(name: string, classes: string[]): PatchItem {
  const pkgRel = "nc/bs/" + name + ".java";
  const rel = "ic/src/private/" + pkgRel;
  return {
    path: "D:/workspace/" + rel, rel, label: name + ".java", module: "ic",
    section: "private", pkgRel, target: "replacement/modules/ic/META-INF/hyext/classes/nc/bs",
    layer: { hyext: true, why: "默认模块" }, outRootUsed: "out",
    classes: classes.map(name => ({ name, path: "D:/workspace/out/ic/nc/bs/" + name, fresh: true })),
    blocked: classes.length === 0,
    problems: classes.length ? [] : [{ level: "error", text: "先编译再重扫" }],
  };
}

function web(site: string): PatchItem {
  const rel = site + "/hotwebs/app/index.jsp";
  return {
    path: "D:/workspace/" + rel, rel, label: "index.jsp", module: "hotwebs",
    section: "hotwebs", pkgRel: "app/index.jsp", target: "replacement/hotwebs/app", layer: null,
    classes: [], problems: [], blocked: false, outRootUsed: null,
  };
}

const main = java("Main", ["Main.class", "Main$Inner.class"]);
const other = java("Other", ["Other.class"]);
const missing = java("Missing", []);
const first = web("site1");
const second = web("site2");
const items = [main, other, missing, first, second];
const scanData: PatchScan = {
  items, root: "D:/workspace", problems: [], outRoots: ["out"], javaCount: 3, classCount: 3, blockedCount: 1,
  outputPlan: {
    revision: "scan-revision",
    outputs: items.map(item => {
      const name = item.pkgRel.split("/").pop()!;
      return {
        source: item.path, predicted: item.blocked,
        target: item.target + "/" + name.replace(/\.java$/, ".class"),
        entries: [name, ...item.classes.map(part => part.name)].map(entry => item.target + "/" + entry),
      };
    }),
  },
};

function button(parent: ParentNode, text: string) {
  const match = [...parent.querySelectorAll("button")].find(button => button.textContent?.trim() === text);
  expect(match, text).toBeDefined();
  return match!;
}

async function withWorkspace(run: (host: HTMLDivElement, render: () => Promise<void>) => Promise<void>) {
  mocks.scannedAt = 1;
  mocks.build.mockReset();
  mocks.refresh.mockReset();
  localStorage.clear();
  const host = document.createElement("div");
  const root = createRoot(host);
  const navigate = vi.fn();
  const render = () => act(async () => root.render(<PatchWorkspace onNavigate={navigate} />));
  document.body.append(host);
  document.documentElement.dataset.motion = "reduce";
  try {
    await render();
    await run(host, render);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    delete document.documentElement.dataset.motion;
  }
}

it("按产物和来源筛选，批选只改变展开且无冲突的组，并同步左侧勾选", async () => {
  await withWorkspace(async host => {
    const search = host.querySelector<HTMLInputElement>('input[aria-label="筛选落位"]')!;
    const batch = host.querySelector<HTMLInputElement>('input[aria-label="勾选筛选结果"]')!;
    const filter = (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, value);
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.textContent).toContain("预测 · 待编译");
    expect(host.textContent).toContain("1 处落位冲突");
    expect(host.querySelector<HTMLInputElement>('input[aria-label="选中 Missing.class"]')?.disabled).toBe(true);

    await filter("Main$Inner.class");
    expect(host.querySelector('input[aria-label="选中 Other.class"]')).toBeNull();
    await act(async () => batch.click());
    expect(host.querySelector(".pk-prog")?.getAttribute("title")).toBe("已勾 3 / 5");
    expect(batch.checked).toBe(false);
    await act(async () => button(host, "折叠目录").click());
    expect(batch.disabled).toBe(true);
    await act(async () => button(host, "全部展开").click());

    await filter("");
    expect(host.querySelector<HTMLInputElement>('input[aria-label="选中 Other.class"]')?.checked).toBe(true);
    expect(host.querySelector<HTMLInputElement>('input[aria-label="选中 Main.class"]')?.checked).toBe(false);
    await act(async () => button(host.querySelector(".pk-list")!, "全选").click());
    expect(host.querySelector<HTMLInputElement>('input[aria-label="选中 Main.class"]')?.checked).toBe(true);
    await filter("site2/hotwebs");
    expect(host.querySelector('input[aria-label="选中 index.jsp"]')).not.toBeNull();
    expect(batch.disabled).toBe(true);
  });
});

it("冲突可以指定来源或跳过，复核窗口拒绝旧清单并提示重扫", async () => {
  await withWorkspace(async (host, render) => {
    const build = host.querySelector<HTMLButtonElement>(".pk-btn-primary")!;
    expect(build.disabled).toBe(true);
    await act(async () => button(host, second.rel).click());
    expect(host.textContent).not.toContain("1 处落位冲突");
    expect(host.querySelector(".pk-prog")?.getAttribute("title")).toBe("已勾 3 / 5");
    await act(async () => button(host, "跳过落位").click());
    expect(host.querySelector(".pk-prog")?.getAttribute("title")).toBe("已勾 2 / 5");
    await act(async () => button(host, second.rel).click());
    await act(async () => build.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Main$Inner.class");
    expect(dialog.textContent).toContain("update.sql");
    mocks.scannedAt += 1;
    await render();
    expect(dialog.textContent).toContain("清单已更新，请返回复核");
    expect(button(dialog, "生成 3 项").disabled).toBe(true);
    await act(async () => button(dialog, "取消").click());

    mocks.build.mockResolvedValue("rescan");
    await act(async () => build.click());
    await act(async () => button(document, "生成 3 项").click());
    expect(mocks.build).toHaveBeenCalledExactlyOnceWith([main.path, other.path, second.path], {
      files: items.map(item => item.path), revision: "scan-revision",
    });
    expect(host.textContent).toContain(PATCH_RESCAN_REQUIRED);
    expect(build.disabled).toBe(true);
    await act(async () => button(host, "重新扫描落位").click());
    expect(mocks.refresh).toHaveBeenCalledOnce();
    mocks.scannedAt += 1;
    await render();
    expect(build.disabled).toBe(false);
  });
});
