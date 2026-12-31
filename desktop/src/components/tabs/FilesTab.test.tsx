import { DockRegion } from "../workspace/WorkbenchDock";
// @vitest-environment jsdom
import { act, Suspense, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// 本用例覆盖完整工作台接线，提前完成编辑器依赖的测试转换。
import "./FilesTab";
import FileEntry from "../workspace/FileEntry";
import { WorkbenchFrame } from "../workspace/WorkbenchFrame";
import { setSession } from "../../lib/workspaceSession";
import { closePalette, getPalette, openPalette } from "../../lib/paletteStore";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), toast: vi.fn() }));
// 服务面板与状态栏胶囊都走 useQuery（server-status）：这里给一份空状态，不让测试去碰真实后端
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useQuery: () => ({ data: undefined, refetch: vi.fn(), isError: false, error: null }),
}));
vi.mock("../workspace/TreeSvnProvider", () => ({ TreeSvnProvider: ({ children }: { children: import("react").ReactNode }) => <>{children}</> }));
// 文件树要订阅 fs-changed：给个空注册，本测试不关心外部改动
vi.mock("../../lib/tauri", () => ({
  invoke: mocks.invoke,
  listen: async () => () => {},
}));
vi.mock("../../components/ui/toast", () => ({ toast: mocks.toast }));
vi.mock("../../hooks/usePrefersReducedMotion", () => ({ usePrefersReducedMotion: () => true }));
// 任何一条链只要摸到编辑器就会加载真 Monaco（要 worker / canvas，jsdom 里第一行
// `document.queryCommandSupported` 就炸）。本测试只关心文件页的接线，整块替掉。
vi.mock("../../lib/monacoSetup", () => ({ initMonaco: vi.fn(), monaco: {} }));
// 编辑器要 Monaco，jsdom 里起不来；本测试只关心文件页的接线
vi.mock("../workspace/EditorPane", () => ({
  EditorPane: () => <div data-testid="editor-pane" />,
}));
// 编辑器动作会 import 真的 monacoSetup（要 worker / canvas），本测试不关心命令面板里那几条，
// 给个空清单即可
vi.mock("../../lib/editorActions", () => ({
  EDITOR_COMMANDS: [],
  currentIsJava: () => false,
  runEditorCommand: () => false,
  setRenameRequest: vi.fn(),
  setGenerateRequest: vi.fn(),
}));
vi.mock("../../lib/editorStore", () => ({
  onDirtyChange: () => () => {},
  openModel: vi.fn(),
  closeModel: vi.fn(),
  renameModel: vi.fn(),
  markSaved: vi.fn(),
  getModel: vi.fn(() => undefined),
  getText: vi.fn(() => ""),
  replaceContent: vi.fn(),
  // ecj 标记接线会订阅打开/关闭；jsdom 里没有 model，空实现就够了
  forEachModel: () => {},
  onModelLifecycle: () => () => {},
}));
// 代码智能依赖 Monaco 与后端事件，jsdom 里起不来；这里只验证文件页没有因它挂掉
vi.mock("../../lib/lang", () => ({
  initLang: vi.fn(async () => {}),
  ensureLang: vi.fn(),
  langReady: () => false,
  getLangView: () => ({ enabled: false }),
  // 文件页挂载会经过 `useLangWiring`，它在工作区变化时预热代码智能
  prepareLang: vi.fn(async () => {}),
  stopLang: vi.fn(async () => {}),
  setNavHandler: vi.fn(),
  navigate: vi.fn(),
  inLangModule: () => false,
  loadJdtSource: vi.fn(),
  restartLang: vi.fn(),
  onLangReadyChange: vi.fn(() => () => {}),
  useLangView: () => ({
    state: "stopped",
    module: null,
    message: "",
    sourceFiles: 0,
    jarCount: 0,
    settled: false,
  }),
}));
vi.mock("../../lib/compile", () => ({
  compileModule: vi.fn(),
  compileAllModules: vi.fn(),
  compileCancel: vi.fn(async () => {}),
  compileFileOrThrow: vi.fn(),
  onCompileLog: vi.fn(async () => () => {}),
  onBuildProgress: vi.fn(async () => () => {}),
  buildRebuildAll: vi.fn(),
  buildRebuildModule: vi.fn(),
}));

const ROOT = "C:\\w\\newar";
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

/**
 * 文件页不再是「所有页面的宿主」：它只往外壳的槽位里 portal 内容。
 * 测试要自己搭一层外壳，组合方式与 App 里的 WorkbenchShell 一致
 * （FilesTab 必须在 frame 内部才拿得到 dock 上下文）。
 */
const frame = (activeTool: string, tool: ReactNode = null) => (
  <WorkbenchFrame
    activeTool={activeTool}
    tool={
      <>
        <Suspense fallback={null}><FileEntry activeTool={activeTool} /></Suspense>
        {tool}
      </>
    }
    tree={null}
    tabs={null}
    editor={null}
    output={null}
    status={null}
  />
);

const render = async (activeTool = "files", tool: ReactNode = null) => {
  await act(async () => root.render(frame(activeTool, tool)));
  await act(() => vi.dynamicImportSettled());
};

const buttonByText = (text: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as
    | HTMLButtonElement
    | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  setSession({ root: undefined });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  mocks.invoke.mockImplementation(async (cmd: string) => {
    if (cmd === "get_workspace") return null;
    if (cmd === "fs_list_dir") return [];
    if (cmd === "fs_encoding_marks") return [];
    if (cmd === "set_workspace") return ROOT;
    throw new Error(`unexpected command: ${cmd}`);
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  // 侧栏视图与底部标签都是模块级仓库：不还原，后面的用例会互相污染
  closePalette();
  setSession({ panelTab: "problems", panelOpen: true, serviceExpanded: false });
});

describe("文件页", () => {
  it("没有工作区时保留工作台框架与打开引导，不创建编辑器", async () => {
    await render();
    expect(container.querySelector(".wb-start h2")?.textContent).toBe("打开工程");
    expect(container.querySelector('[data-testid="editor-pane"]')).toBeNull();
    expect(container.querySelector(".wb-root")).toBeTruthy();
    // 工程路径仍由系统文件夹选择器提供。
    expect(container.querySelector("input")).toBeNull();
    expect(buttonByText("选择工程目录")?.disabled).toBe(false);
  });

  it("选文件夹后把后端返回的规范化路径写回会话，页面切到正常布局", async () => {
    mocks.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_workspace") return null;
      if (cmd === "pick_folder") return ROOT;
      if (cmd === "set_workspace") return ROOT;
      return [];
    });
    await render();
    await act(async () => buttonByText("选择工程目录")!.click());
    await act(() => vi.dynamicImportSettled());
    await act(() => vi.dynamicImportSettled());

    expect(mocks.invoke).toHaveBeenCalledWith("pick_folder", {
      title: "选择 NC 二开工程根目录",
      defaultPath: null,
    });
    expect(mocks.invoke).toHaveBeenCalledWith("set_workspace", { path: ROOT });
    expect(container.querySelector(".wb-root")).toBeTruthy();
    expect(container.textContent).toContain("工程文件");
  });

  it("搜索入口打开顶部浮层，文件树与 NC 服务保留编辑器节点", async () => {
    mocks.invoke.mockImplementation(async (cmd: string) => cmd === "get_workspace" ? ROOT : []);
    await render();
    const editor = container.querySelector('[data-testid="editor-pane"]');
    expect(editor).toBeTruthy();

    const tree = container.querySelector(".wb-tree");
    await act(async () => openPalette("search"));
    expect(getPalette()).toMatchObject({ open: true, mode: "search" });
    expect(container.querySelector('[data-testid="editor-pane"]')).toBe(editor);
    expect(container.querySelector(".wb-tree")).toBe(tree);
    expect(container.querySelector(".wb-tree input[list]")).toBeNull();
    await act(async () => closePalette());

    // 文档型工具仍然占文档区，编辑器留在 DOM 里
    await render("db", <DockRegion region="document"><div>SQL 查询</div></DockRegion>);
    expect(container.querySelector('[data-testid="editor-pane"]')).toBe(editor);
    expect((container.querySelector(".wb-code-surface") as HTMLElement).hidden).toBe(true);

    // NC 服务是底部面板的一个标签：不占导航页签，也没有独立的工具页。
    // 切回文件工具页再开服务面板——文档页（db）还占着文档槽时编辑器本就该让位
    await render("files");
    await act(async () => setSession({ panelOpen: true, panelTab: "svc" }));
    expect(container.querySelector('[data-testid="editor-pane"]')).toBe(editor);
    expect(container.querySelector('.sc-run-toolbar [role="tablist"]')?.getAttribute("aria-orientation")).toBe("horizontal");
    expect(container.querySelector('.sc-run-toolbar [role="tab"][aria-selected="true"] strong')?.textContent).toBe("中间件");
    await act(async () => buttonByText("展开阅读")!.click());
    // 展开底部面板不再给代码面加 `hidden`（那会让两个面同时隐藏、主区纯白），
    // 改由 `.wb-main[data-panel-expanded]` 在 CSS 里收起两个面；
    // 编辑器节点本身仍然留在 DOM 里（不重挂、草稿不丢）。
    expect((container.querySelector(".wb-main") as HTMLElement).hasAttribute("data-panel-expanded")).toBe(true);
    expect(container.querySelector('[data-testid="editor-pane"]')).toBe(editor);
    await act(async () => buttonByText("恢复布局")!.click());
    expect((container.querySelector(".wb-main") as HTMLElement).hasAttribute("data-panel-expanded")).toBe(false);
  });

  it("有工作区时渲染标题栏动作、标签条、编译按钮与状态栏", async () => {
    setSession({
      root: ROOT,
      tabs: [
        {
          path: `${ROOT}\\modules\\ic\\A.java`,
          name: "A.java",
          encoding: "UTF-8",
          hasBom: false,
          eol: "CRLF",
          mtimeMs: 1,
          dirty: false,
          eolChanged: false,
          readOnly: true,
          readOnlyReason: "mixed",
          lines: 10,
          bytes: 320,
        },
      ],
      activePath: `${ROOT}\\modules\\ic\\A.java`,
      panelOpen: false,
      tree: {
        root: ROOT,
        expanded: new Set([ROOT]),
        marks: {},
        dirs: { [ROOT]: { status: "ok", items: [{ name: "modules", isDir: true, size: 0 }] } },
      },
    });
    mocks.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_workspace") return ROOT;
      return [];
    });
    await render();

    // 资源操作只放新建；搜索与工程切换在顶栏统一入口。
    const resourceMenu = container.querySelector<HTMLButtonElement>('[aria-label="更多资源操作"]')!;
    await act(async () => resourceMenu.click());
    const resourceActions = Array.from(document.querySelectorAll('[role="menuitem"]')).map(item => item.textContent);
    expect(resourceActions).toContain("新建文件");
    expect(resourceActions).toContain("新建文件夹");
    expect(resourceActions).not.toContain("更换工作区目录");
    await act(async () => resourceMenu.click());
    // 标签 + 只读徽标 + 编译按钮
    expect(container.querySelector(".wb-tab-name")?.textContent).toBe("A.java");
    expect(container.querySelector(".wb-status-warn")?.textContent).toBe("只读");
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="编辑器布局"]')!.click());
    const menu = document.querySelector('[role="menu"]:not([aria-hidden="true"])')!;
    expect(menu.textContent).toContain("当前模块：modules");
    expect([...menu.querySelectorAll('[role="menuitem"]')].some(item => item.textContent?.startsWith("编译当前模块"))).toBe(true);
    // 混合换行提示条带两个统一选项
    expect(container.textContent).toContain("混合换行");
    expect(buttonByText("统一为 CRLF 并编辑")).toBeTruthy();
    // 状态栏有路径与行列
    expect(container.querySelector(".wb-status-path")?.textContent).toBe(
      `${ROOT}\\modules\\ic\\A.java`,
    );
    expect(container.querySelector('[aria-label="当前文件状态"]')?.textContent).toContain("1:1");
  });
});
