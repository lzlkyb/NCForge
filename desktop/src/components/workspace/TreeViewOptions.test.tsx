// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TreeHeader } from "./TreeHeader";
import { setCompactPackages, setRevealOnOpen, setNcStructure, setPackageView } from "../../lib/treeViewPrefs";
import { setDirectSwitch } from "../../lib/projectSwitchPref";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ ncReady: false }));
vi.mock("../../hooks/useNcComponents", () => ({ useNcComponents: () => ({ bcNames: new Set(h.ncReady ? ["test"] : []) }) }));

const noop = () => {};
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  setCompactPackages(true);
  setRevealOnOpen(true);
  // 第三个开关默认关：跨工程切换代价大，先确认
  setDirectSwitch(false);
  setPackageView(false);
  setNcStructure(false);
  localStorage.clear();
  h.ncReady = false;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

const renderHeader = () =>
  act(async () =>
    root.render(
      <TreeHeader
        root={"C:\\w\\newar"}
        canCollapse={false}
        onCollapseAll={noop}
        onCreateFile={noop}
        onCreateDir={noop}
      />,
    ),
  );

const byLabel = (label: string) =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const openOptions = () => act(async () => byLabel("更多资源操作")!.click());
const option = (label: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]')).find(button => button.textContent === label)!;

describe("树视图开关", () => {
  it("自动定位常驻顶部，低频视图设置在菜单且没有重复定位入口", async () => {
    await renderHeader();
    const reveal = byLabel("自动定位");
    expect(reveal).toBeTruthy();
    expect(reveal!.closest(".wb-pane-title")).toBeTruthy();
    expect(reveal!.getAttribute("aria-pressed")).toBe("true");
    expect(reveal!.title).toContain("展开并定位");
    expect(reveal!.querySelector("svg")?.getAttribute("width")).toBe("16");
    expect(byLabel("资源树视图选项")).toBeNull();
    expect(option("压缩中间包")).toBeUndefined();
    await openOptions();
    expect(option("自动定位")).toBeUndefined();
    expect(document.querySelectorAll('[aria-label="自动定位"]')).toHaveLength(1);
    const compact = option("压缩中间包");
    const direct = option("跨工程直接切换");
    expect(compact).toBeTruthy();
    expect(direct).toBeTruthy();
    expect(compact!.getAttribute("aria-checked")).toBe("true");
    expect(direct!.getAttribute("aria-checked")).toBe("false");
    expect(option("NC 结构视图").disabled).toBe(true);
    expect(document.body.textContent).toContain("当前工程未登记 NC 业务组件");
  });

  it("顶部自动定位可直接双向切换，保留焦点并独立落盘", async () => {
    await renderHeader();
    const reveal = byLabel("自动定位")!;

    await act(async () => { reveal.focus(); reveal.click(); });
    expect(document.activeElement).toBe(reveal);
    expect(reveal.getAttribute("aria-pressed")).toBe("false");
    expect(reveal.title).toContain("已关闭");
    expect(byLabel("更多资源操作")!.getAttribute("aria-expanded")).toBe("false");
    expect(localStorage.getItem("ncforge.tree.revealMode")).toBe("off");
    // 其他开关不受牵连
    await openOptions();
    expect(option("压缩中间包").getAttribute("aria-checked")).toBe("true");
    expect(localStorage.getItem("ncforge.tree.compactPackages")).toBeNull();
    expect(option("跨工程直接切换").getAttribute("aria-checked")).toBe("false");
    await openOptions();
    await act(async () => reveal.click());
    expect(reveal.getAttribute("aria-pressed")).toBe("true");
    expect(reveal.title).toContain("已开启");
    expect(localStorage.getItem("ncforge.tree.revealMode")).toBe("selectScroll");
  });

  it("点压缩中间包切成逐层并落盘", async () => {
    await renderHeader();
    await openOptions();
    const compact = option("压缩中间包");

    await act(async () => compact.click());
    await openOptions();
    expect(option("压缩中间包").getAttribute("aria-checked")).toBe("false");
    expect(localStorage.getItem("ncforge.tree.compactPackages")).toBe("0");
    expect(byLabel("自动定位")!.getAttribute("aria-pressed")).toBe("true");
  });

  it("跨工程直接切换默认关，点开后才落盘", async () => {
    await renderHeader();
    await openOptions();
    const direct = option("跨工程直接切换");

    await act(async () => direct.click());
    await openOptions();
    expect(option("跨工程直接切换").getAttribute("aria-checked")).toBe("true");
    expect(localStorage.getItem("ncforge.tree.directSwitch")).toBe("1");
    // 另外两个开关不受影响
    expect(byLabel("自动定位")!.getAttribute("aria-pressed")).toBe("true");
    expect(option("压缩中间包").getAttribute("aria-checked")).toBe("true");
  });

  it("包视图里 NC 结构不可用：源码根已经平铺，没有 src 层可摊平", async () => {
    h.ncReady = true;
    await renderHeader();
    await openOptions();
    expect(option("NC 结构视图").disabled).toBe(false);
    await act(async () => option("NC 结构视图").click());
    await openOptions();
    expect(option("NC 结构视图").getAttribute("aria-checked")).toBe("true");
    await act(async () => setPackageView(true));
    await openOptions();
    expect(option("NC 结构视图").disabled).toBe(true);
    // 勾选态跟着视图走：包视图里它是「点了没反应」的开关，不显示为开着
    expect(option("NC 结构视图").getAttribute("aria-checked")).toBe("false");
    expect(document.body.textContent).toContain("包视图已把源码根平铺到工程根");
    // 设置保留：切回文件视图仍然开着
    await act(async () => setPackageView(false));
    await openOptions();
    expect(option("NC 结构视图").disabled).toBe(false);
    expect(option("NC 结构视图").getAttribute("aria-checked")).toBe("true");
  });

  it("自动定位三档在菜单里单选，与标题栏开关同源", async () => {
    await renderHeader();
    await openOptions();
    expect(option("关闭（不跟随）").getAttribute("aria-checked")).toBe("false");
    expect(option("只选中，不滚动").getAttribute("aria-checked")).toBe("false");
    expect(option("选中并滚动").getAttribute("aria-checked")).toBe("true");
    await act(async () => option("只选中，不滚动").click());
    expect(localStorage.getItem("ncforge.tree.revealMode")).toBe("select");
    expect(byLabel("自动定位")!.getAttribute("aria-pressed")).toBe("true");
    await openOptions();
    await act(async () => option("关闭（不跟随）").click());
    expect(byLabel("自动定位")!.getAttribute("aria-pressed")).toBe("false");
  });
});
