// @vitest-environment jsdom
/**
 * 「导入工程」弹框（v2：用户主动导入、零自动）。
 *
 * 盯四件「看着能用、其实没接上」的事：
 * ① 候选点选进清单、已导入可移除——弹框里看到的清单就是落盘的清单（整表替换）；
 * ② 「浏览…」链接导入工作区外的目录（候选区没有它，但清单里必须有）；
 * ③ 移除还有打开标签的工程要 toast 明示「移除后将不能保存」（白名单收紧后只读）；
 * ④ 保存后必须 invalidateTreeProjects——否则树顶/元数据/搜索芯片要等 30s 缓存过期。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImportProjectsDialog } from "./ImportProjectsDialog";
import { openImportDialog, closeImportDialog } from "../../lib/projectImport";
import { setSession, type TabMeta } from "../../lib/workspaceSession";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  toast: vi.fn(),
  invalidate: vi.fn(),
}));
vi.mock("../../lib/tauri", () => ({ invoke: mocks.invoke }));
vi.mock("../ui/toast", () => ({ toast: mocks.toast }));
vi.mock("../../hooks/useTreeProjects", () => ({ invalidateTreeProjects: mocks.invalidate }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROOT = "C:\\w\\newar";
const WS = "C:\\w";

const CANDIDATES = [
  { name: "EyePortal", path: "C:\\w\\EyePortal", imported: false },
  { name: "newar", path: ROOT, imported: false },
  { name: "pm", path: "C:\\w\\pm", imported: false },
];

/** 当前落盘的导入清单；测试里改它模拟「上次保存的样子」。 */
let stored: { name: string; path: string }[] | null = null;
let picked: string | null = null;

const tab = (path: string): TabMeta => ({
  path,
  name: path.split("\\").pop() ?? path,
  encoding: "UTF-8",
  hasBom: false,
  eol: "CRLF",
  mtimeMs: 1,
  dirty: false,
  eolChanged: false,
  readOnly: false,
  readOnlyReason: null,
  lines: 1,
  bytes: 32,
});

const invokeImpl = async (cmd: string, args?: Record<string, unknown>) => {
  if (cmd === "workspace_candidates") {
    // imported 标按落盘清单算（与后端 candidates() 同口径）
    return CANDIDATES.map((c) => ({
      ...c,
      imported: (stored ?? []).some((m) => m.path.toLowerCase() === c.path.toLowerCase()),
    }));
  }
  if (cmd === "get_config") return { workspace_dir: WS, project_members: stored };
  if (cmd === "save_project_members") {
    stored = (args?.members ?? []) as { name: string; path: string }[];
    return stored;
  }
  if (cmd === "pick_folder") return picked;
  throw new Error(`unexpected command: ${cmd}`);
};

const flush = async (times = 3) => {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
};

/** 等 Modal 的退场动画（140ms）真正走完，再断言「弹框已关」。 */
const settle = async () => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 260));
  });
  await flush();
};

const open = async () => {
  await act(async () => openImportDialog());
  await flush();
};

const btn = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.textContent?.includes(text),
  );

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  closeImportDialog();
  stored = null;
  picked = null;
  setSession({ root: ROOT, tabs: [] });
  mocks.invoke.mockImplementation(invokeImpl);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root.render(<ImportProjectsDialog />);
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  setSession({ root: null, tabs: [] });
});

describe("ImportProjectsDialog", () => {
  // 🔴 2026-11-27 新口径：清单为 null = 后端按工作区目录自动全量显示，
  // 所以弹框必须把候选全部预选上，否则「树上有 N 个、弹框说 0 个」自相矛盾。
  it("清单为 null ⇒ 自动全选（打开 workspace 就看到全部工程）", async () => {
    stored = null;
    await open();
    expect(btn("导入 3 个工程")).toBeTruthy();
    expect(document.body.textContent).toContain("已导入 3 个工程");
  });

  it("全不选 / 全选 可来回切（数量跟着变）", async () => {
    stored = null;
    await open();
    await act(async () => btn("全不选")!.click());
    expect(btn("导入 0 个工程")).toBeTruthy();
    await act(async () => btn("全选")!.click());
    expect(btn("导入 3 个工程")).toBeTruthy();
  });

  it("候选点击进清单，保存走整表替换并让各处缓存失效", async () => {
    // 显式空清单（`[]`）：候选全部未导入。`null` 是「自动全选」，见后面两条用例
    stored = [];
    await open();
    // 三个候选都未导入（显式空清单 ⇒ 预选为空，按后端序排列）
    expect(btn("pm")).toBeTruthy();
    expect(btn("EyePortal")).toBeTruthy();

    await act(async () => btn("pm")!.click());
    // 点过的候选标成已导入（aria-pressed），仍可再点移除
    expect(btn("pm")!.getAttribute("aria-pressed")).toBe("true");

    await act(async () => btn("导入 1 个工程")!.click());
    await flush();
    // 落盘的是整份清单（含刚点的 pm），不是「增量补丁」
    expect(mocks.invoke).toHaveBeenCalledWith("save_project_members", {
      members: [{ name: "pm", path: "C:\\w\\pm" }],
    });
    // 树顶 / 元数据 / 搜索芯片的 30s 缓存必须立刻失效
    expect(mocks.invalidate).toHaveBeenCalledTimes(1);
    // 保存后弹框自己关掉（等退场动画走完再断言）
    await settle();
    expect(btn("导入 1 个工程")).toBeFalsy();
    expect(document.body.textContent).not.toContain("候选工程");
  });

  it("没改就不写盘：打开即见的清单保存按钮禁用", async () => {
    stored = [{ name: "pm", path: "C:\\w\\pm" }];
    await open();
    const save = btn("导入 1 个工程")!;
    expect(save.disabled).toBe(true);
    expect(mocks.invoke).not.toHaveBeenCalledWith("save_project_members", expect.anything());
  });

  it("「浏览…」链接导入工作区外的目录（候选区没有也算数）", async () => {
    stored = [];
    picked = "D:\\elsewhere\\lib";
    await open();
    await act(async () => btn("浏览…")!.click());
    await flush();
    // 名字取目录名；不在候选区也进了已导入列表
    expect(document.body.textContent).toContain("D:\\elsewhere\\lib");

    await act(async () => btn("导入 1 个工程")!.click());
    await flush();
    expect(mocks.invoke).toHaveBeenCalledWith("save_project_members", {
      members: [{ name: "lib", path: "D:\\elsewhere\\lib" }],
    });
  });

  it("重复链接同一目录只进一次清单", async () => {
    stored = [];
    picked = "D:\\elsewhere\\lib";
    await open();
    await act(async () => btn("浏览…")!.click());
    await flush();
    await act(async () => btn("浏览…")!.click());
    await flush();
    expect(mocks.toast).toHaveBeenCalledWith("这个工程已经在导入清单里", "warning");
    await act(async () => btn("导入 1 个工程")!.click());
    await flush();
    expect(mocks.invoke).toHaveBeenCalledWith("save_project_members", {
      members: [{ name: "lib", path: "D:\\elsewhere\\lib" }],
    });
  });

  it("移除还有打开标签的工程：toast 明示不能保存，空态显示锁定的主工程行", async () => {
    stored = [{ name: "pm", path: "C:\\w\\pm" }];
    // 弹框已挂载并订阅了 session：改 store 要裹在 act 里
    await act(async () => setSession({ root: ROOT, tabs: [tab("C:\\w\\pm\\src\\A.java"), tab("C:\\w\\pm\\src\\B.java")] }));
    await open();
    expect(document.body.textContent).toContain("已导入 1 个工程");

    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="移除 pm"]')!.click());
    expect(mocks.toast).toHaveBeenCalledWith("还有 2 个打开的标签，移除后将不能保存", "warning");
    // 清单空了：主工程兜底行锁死（没有移除按钮），并说明这只是兜底不是身份
    expect(document.body.textContent).toContain("主工程");
    expect(document.querySelector('button[aria-label="移除 pm"]')).toBeNull();
    expect(document.body.textContent).toContain("未导入任何工程");

    // 空清单也是合法保存（回到「只显示主工程」）
    await act(async () => btn("导入 0 个工程")!.click());
    await flush();
    expect(mocks.invoke).toHaveBeenCalledWith("save_project_members", { members: [] });
    expect(mocks.invalidate).toHaveBeenCalledTimes(1);
  });

  it("已导入的候选排在未导入之后（方案 §2.2）", async () => {
    stored = [{ name: "newar", path: ROOT }];
    await open();
    // 只取候选行（button.imp-row）：已导入列表是 div.imp-row，不混进来
    const rows = [...document.querySelectorAll<HTMLElement>("button.imp-row")];
    const names = rows.map((r) => r.querySelector(".imp-row-name")?.textContent);
    // newar 已导入（在 candidates 里 imported=true）⇒ 排到未导入的 pm/EyePortal 之后
    expect(names).toEqual(["EyePortal", "pm", "newar"]);
    expect(rows[2].getAttribute("data-imported")).toBe("true");
  });
});
