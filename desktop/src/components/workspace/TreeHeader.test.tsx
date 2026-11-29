// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TreeHeader } from "./TreeHeader";
import { treeFilterFor } from "../../lib/treeFilter";
import { setPackageView, setRevealOnOpen } from "../../lib/treeViewPrefs";
import { useImportDialog } from "../../lib/projectImport";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
const createFile = vi.fn(), createDir = vi.fn();
const collapse = vi.fn();
beforeEach(() => {
  localStorage.clear(); createFile.mockClear(); createDir.mockClear();
  treeFilterFor("C:/w").set({ text: "", open: false }); setPackageView(false); setRevealOnOpen(false);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  collapse.mockClear();
  act(() => root.render(<TreeHeader root="C:/w" projectCount={2} canCollapse onCollapseAll={collapse}
    onCreateFile={createFile} onCreateDir={createDir} />));
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ""; });
it("名称过滤和文件/包视图可用，全文搜索与切换工程归顶栏", async () => {
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="过滤资源树入口"]')!.click());
  expect(treeFilterFor("C:/w").get().open).toBe(true);
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="包视图"]')!.click());
  expect(host.querySelector('[aria-label="包视图"]')?.getAttribute("aria-pressed")).toBe("true");
  expect(host.querySelector('[aria-label="全工程搜索"]')).toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="更多资源操作"]')!.click());
  expect(document.body.textContent).not.toContain("更换工作区目录");
  expect(document.body.textContent).not.toContain("最近工作区");
  // v2 说明行：无「当前工程」身份——编译按焦点文件所属工程走，SVN 按各工程各自 wc 走
  expect(host.querySelector(".wb-tree-scope")?.textContent).toBe("2 个工程");
  expect(host.querySelector('[aria-label="导入或管理工程"]')?.textContent).toBe("管理工程");
});
it("单工程在数量旁直接提供带文字的导入入口", () => {
  act(() => root.render(<TreeHeader root="C:/w" projectCount={1} canCollapse onCollapseAll={collapse}
    onCreateFile={createFile} onCreateDir={createDir} />));
  expect(host.querySelector(".wb-code-tree-heading h2")?.textContent).toBe("资源管理器");
  expect(host.querySelector(".wb-tree-scope")?.textContent).toBe("1 个工程");
  expect(host.querySelector('[aria-label="导入或管理工程"]')?.textContent).toBe("导入工程");
});
it("右上角独立「导入或管理工程」按钮直接打开弹框（不再只藏在「更多」菜单里）", async () => {
  function Probe() {
    const { open } = useImportDialog();
    return <span data-testid="import-open">{open ? "open" : "closed"}</span>;
  }
  act(() => root.render(<><TreeHeader root="C:/w" projectCount={3} canCollapse onCollapseAll={collapse}
    onCreateFile={createFile} onCreateDir={createDir} /><Probe /></>));
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="导入或管理工程"]')!.click());
  expect(host.querySelector('[data-testid="import-open"]')?.textContent).toBe("open");
});
it("新建文件与文件夹保持独立动作", async () => {
  for (const label of ["新建文件", "新建文件夹"]) {
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="更多资源操作"]')!.click());
    const item = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(button => button.textContent === label)!;
    await act(async () => item.click());
  }
  expect(createFile).toHaveBeenCalledTimes(1); expect(createDir).toHaveBeenCalledTimes(1);
});
it("全部折叠为自动定位左侧的独立按钮", () => {
  const button = host.querySelector<HTMLButtonElement>('[aria-label="全部折叠"]')!;
  expect(button.nextElementSibling?.getAttribute("aria-label")).toBe("自动定位");
  act(() => button.click());
  expect(collapse).toHaveBeenCalledOnce();
  expect(host.querySelector('[aria-label="自动定位"]')?.getAttribute("aria-pressed")).toBe("false");
});
it("「更多」菜单可打开导入工程弹框（v2：用户主动导入的常驻入口）", async () => {
  function Probe() {
    const { open } = useImportDialog();
    return <span data-testid="import-open">{open ? "open" : "closed"}</span>;
  }
  act(() => root.render(<><TreeHeader root="C:/w" projectCount={2} canCollapse onCollapseAll={collapse}
    onCreateFile={createFile} onCreateDir={createDir} /><Probe /></>));
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="更多资源操作"]')!.click());
  const item = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    .find((b) => b.textContent === "导入工程…")!;
  expect(item).toBeTruthy();
  await act(async () => item.click());
  expect(document.querySelector('[data-testid="import-open"]')?.textContent).toBe("open");
});
