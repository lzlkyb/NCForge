// @vitest-environment jsdom
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsLayout } from "./SettingsLayout";
import { CommonSettings } from "./CommonSettings";
import { SettingsRow } from "../ui/SettingsRow";
import { ToggleRow } from "../ui/ToggleRow";
import { SettingsGroup } from "./SettingsGroup";
import { clearSettingsRequest, getSettingsRequest, requestSettingsSection, requestSettingItem } from "../../lib/settingsJump";
import { getSideOpen, setSideOpen } from "../../lib/layoutStore";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLDivElement;
let wasSideOpen: boolean;
beforeEach(() => {
  wasSideOpen = getSideOpen();
  clearSettingsRequest();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  clearSettingsRequest();
  setSideOpen(wasSideOpen);
  vi.unstubAllGlobals();
});

async function render(): Promise<ReactElement> {
  const el = <SettingsLayout sections={[
    { label: "外观与常规", aliases: ["外观", "常规"], group: "工作台", content: <SettingsRow id="density" label="界面密度" keywords={["density"]} valueText="标准" control={<button>标准</button>} /> },
    { label: "编辑器", icon: "code", group: "工作台", content: <>
      <SettingsRow id="font" label="字体" keywords={["font"]} valueText="默认字体" control={<input aria-label="字体草稿" defaultValue="" />} />
      <SettingsGroup title="保存" summary="自动保存关"><ToggleRow id="autosave" label="自动保存" checked={false} onChange={() => {}} /></SettingsGroup>
    </> },
    { label: "关于", group: "维护", keywords: ["support"], content: <SettingsRow id="version" label="运行版本" valueText="v1.2.3" /> },
  ]} />;
  await act(async () => root.render(<section className="wb-main">{el}</section>));
  return el;
}
async function search(value: string) {
  const input = container.querySelector<HTMLInputElement>('input[aria-label="搜索设置"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const visiblePage = () => container.querySelector<HTMLElement>(".wb-settings-pages > section:not([hidden])");
const results = () => [...container.querySelectorAll<HTMLButtonElement>(".wb-settings-result")];

describe("设置中心搜索与导航", () => {
  it.each([["查看配置", "NC 安装与检测"], ["管理环境", "测试发版环境"]])("常用设置的%s打开对应分类", async (action, target) => {
    await act(async () => root.render(<SettingsLayout sections={[
      { label: "常用设置", content: <CommonSettings /> },
      { label: target, content: <p>配置详情</p> },
    ]} />));
    expect(visiblePage()?.dataset.settingsSection).toBe("常用设置");
    await act(async () => [...visiblePage()!.querySelectorAll("button")].find(button => button.textContent === action)!.click());
    expect(visiblePage()?.dataset.settingsSection).toBe(target);
  });
  it("滚轮按显示顺序切换分类，保留侧栏和各页正文滚动位置", async () => {
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true })));
    setSideOpen(true);
    await render();
    const menu = container.querySelector<HTMLElement>(".wb-settings-menu")!;
    const body = container.querySelector<HTMLElement>(".wb-settings-body")!;
    const scroll = async (target: HTMLElement, options: WheelEventInit) => {
      const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...options });
      await act(async () => target.dispatchEvent(event));
      return event.defaultPrevented;
    };
    body.scrollTop = 120;
    expect(await scroll(body, { deltaY: 120 })).toBe(false);
    expect(await scroll(menu, { deltaY: 120, ctrlKey: true })).toBe(false);
    expect(visiblePage()?.dataset.settingsSection).toBe("外观与常规");
    // 还没攒够一格：不切分类，也**不吞事件**（吞了侧栏自身就滚不动）
    expect(await scroll(menu, { deltaY: 20 })).toBe(false);
    expect(visiblePage()?.dataset.settingsSection).toBe("外观与常规");
    await scroll(menu, { deltaY: 20 });
    expect(visiblePage()?.dataset.settingsSection).toBe("编辑器");
    expect(menu.querySelector('[aria-current="page"] svg[aria-hidden="true"]:not([data-tone])')).not.toBeNull();
    await scroll(menu, { deltaY: 1, deltaMode: 1 });
    await scroll(menu, { deltaY: 120 });
    expect(visiblePage()?.dataset.settingsSection).toBe("关于");
    expect(menu.querySelector("[aria-current=page]")?.textContent).toBe("关于");
    await scroll(menu, { deltaY: -120 });
    await scroll(menu, { deltaY: -120 });
    expect(visiblePage()?.dataset.settingsSection).toBe("外观与常规");
    expect(body.scrollTop).toBe(120);
    expect(getSideOpen()).toBe(true);
  });
  it("侧栏自己装不下时先让它滚，滚到边界才切分类", async () => {
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false })));
    await render();
    const menu = container.querySelector<HTMLElement>(".wb-settings-menu")!;
    const scroll = async (options: WheelEventInit) => {
      const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...options });
      await act(async () => menu.dispatchEvent(event));
      return event.defaultPrevented;
    };
    // jsdom 不做布局，手动装出「侧栏内容超出可视高度」。
    Object.defineProperty(menu, "scrollHeight", { configurable: true, value: 600 });
    Object.defineProperty(menu, "clientHeight", { configurable: true, value: 200 });
    menu.scrollTop = 0;
    // 中间位置：不切分类，也不吞事件（吞了侧栏就永远滚不动、看不到下面的分类）
    expect(await scroll({ deltaY: 120 })).toBe(false);
    expect(visiblePage()?.dataset.settingsSection).toBe("外观与常规");
    // 顶边界向上：同样让原生滚动优先
    expect(await scroll({ deltaY: -120 })).toBe(false);
    expect(visiblePage()?.dataset.settingsSection).toBe("外观与常规");
    // 滚到底边界向下：这时才切分类
    menu.scrollTop = 400;
    expect(await scroll({ deltaY: 120 })).toBe(true);
    expect(visiblePage()?.dataset.settingsSection).toBe("编辑器");
  });
  it("首末分类之外没有目标时不吞滚轮事件", async () => {
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false })));
    await render();
    const menu = container.querySelector<HTMLElement>(".wb-settings-menu")!;
    const scroll = async (options: WheelEventInit) => {
      const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...options });
      await act(async () => menu.dispatchEvent(event));
      return event.defaultPrevented;
    };
    // 首个分类继续向上：没有目标，事件必须放行（否则滚轮在这里彻底没反应）
    expect(visiblePage()?.dataset.settingsSection).toBe("外观与常规");
    expect(await scroll({ deltaY: -120 })).toBe(false);
    expect(visiblePage()?.dataset.settingsSection).toBe("外观与常规");
    // 走到末个分类再继续向下：同样放行
    await scroll({ deltaY: 120 });
    await scroll({ deltaY: 120 });
    expect(visiblePage()?.dataset.settingsSection).toBe("关于");
    expect(await scroll({ deltaY: 120 })).toBe(false);
    expect(visiblePage()?.dataset.settingsSection).toBe("关于");
  });
  it("首次挂载前的旧分类请求按稳定设置 ID 定位新分类", async () => {
    requestSettingItem("外观", "font");
    await render();
    expect(visiblePage()?.dataset.settingsSection).toBe("编辑器");
    expect(document.activeElement?.id).toBe("font");
  });
  it("正文分类按钮可开合侧栏，展开状态与可见分类同步", async () => {
    setSideOpen(false);
    await render();
    const button = [...container.querySelectorAll<HTMLButtonElement>(".wb-settings-commandbar button")].find(b => b.textContent === "分类")!;
    await act(async () => button.click());
    expect(getSideOpen()).toBe(true);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(container.querySelector('.wb-settings-nav [aria-current="page"]'));
    await act(async () => button.click());
    expect(getSideOpen()).toBe(false);
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });
  it("窄窗从分类抽屉一步进入搜索，焦点交给正文输入框", async () => {
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true })));
    setSideOpen(true);
    await render();
    await act(async () => container.querySelector<HTMLButtonElement>(".wb-settings-drawer-search")!.click());
    expect(getSideOpen()).toBe(false);
    expect(document.activeElement).toBe(container.querySelector('[aria-label="搜索设置"]'));
  });
  it("从输入框用方向键浏览候选并返回编辑，输入法确认不打开结果", async () => {
    await render(); await search("编辑器");
    const input = container.querySelector<HTMLInputElement>('[aria-label="搜索设置"]')!;
    const key = async (element: Element, key: string, isComposing = false) => {
      await act(async () => element.dispatchEvent(new KeyboardEvent("keydown", { key, isComposing, bubbles: true, cancelable: true })));
    };
    await key(input, "Enter", true);
    const [first, second] = results();
    await key(input, "ArrowDown");
    expect(document.activeElement).toBe(first);
    await key(first, "ArrowDown");
    expect(document.activeElement).toBe(second);
    await key(second, "ArrowUp");
    expect(document.activeElement).toBe(first);
    await key(first, "ArrowUp");
    expect(document.activeElement).toBe(input);
    await key(input, "ArrowDown");
    await key(first, "Escape");
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("编辑器");
  });
  it("更换搜索词从首行展示新结果，直接命中分类时把焦点交给标题", async () => {
    await render(); await search("编辑器");
    const body = container.querySelector<HTMLElement>(".wb-settings-body")!;
    body.scrollTop = 120;
    await search("support");
    expect(body.scrollTop).toBe(0);
    await act(async () => results()[0].click());
    expect(visiblePage()?.dataset.settingsSection).toBe("关于");
    expect(document.activeElement).toBe(visiblePage()?.querySelector("h1"));
  });
  it("从设置项返回搜索保留关键词和结果滚动位置", async () => {
    await render(); await search("字体");
    const body = container.querySelector<HTMLElement>(".wb-settings-body")!;
    body.scrollTop = 180;
    await act(async () => results()[0].click());
    const button = [...container.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "返回搜索结果")!;
    await act(async () => button.click());
    expect(container.querySelector<HTMLInputElement>('[aria-label="搜索设置"]')?.value).toBe("字体");
    expect(results()[0]?.textContent).toContain("字体");
    expect(body.scrollTop).toBe(180);
  });
  it("窄窗口选分类自动收起侧栏，并将焦点移到正文标题", async () => {
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true })));
    setSideOpen(true);
    await render();
    const editor = [...container.querySelectorAll<HTMLButtonElement>(".wb-settings-nav button")].find(b => b.textContent === "编辑器")!;
    await act(async () => { editor.focus(); editor.click(); });
    expect(getSideOpen()).toBe(false);
    expect(document.activeElement).toBe(visiblePage()?.querySelector("h1"));
    expect(visiblePage()?.className).not.toContain("wb-settings-flash");
  });
  it("宽窗口选分类保留侧栏，窄窗口搜索结果定位后收起侧栏", async () => {
    const media = { matches: false };
    vi.stubGlobal("matchMedia", () => media);
    setSideOpen(true);
    await render();
    await act(async () => container.querySelector<HTMLButtonElement>(".wb-settings-nav button")!.click());
    expect(getSideOpen()).toBe(true);
    media.matches = true;
    await act(async () => setSideOpen(true));
    await search("字体");
    await act(async () => results()[0].click());
    expect(getSideOpen()).toBe(false);
    expect(document.activeElement?.id).toBe("font");
  });
  it("搜索具体设置及当前值，点击后直达并强调目标", async () => {
    await render();
    await search("密度");
    expect(results()).toHaveLength(1);
    expect(results()[0].textContent).toContain("标准");
    await act(async () => results()[0].click());
    expect(visiblePage()?.dataset.settingsSection).toBe("外观与常规");
    expect(container.querySelector("#density")?.className).toContain("wb-settings-flash");
    expect(document.activeElement?.id).toBe("density");
  });
  it("搜索折叠组内项目，定位时自动展开", async () => {
    await render();
    expect(container.querySelector("details")?.open).toBe(false);
    await search("编辑器 自动保存");
    expect(results()).toHaveLength(1);
    await act(async () => results()[0].click());
    expect(container.querySelector("details")?.open).toBe(true);
    expect(document.activeElement?.id).toBe("autosave");
  });
  it("拼音首字母及英文关键词可以定位具体项", async () => {
    await render();
    await search("jmmd");
    expect(results()[0]?.textContent).toContain("界面密度");
    await search("font");
    expect(results()[0]?.textContent).toContain("字体");
  });
  it("无结果可清除并返回原分类，菜单始终完整", async () => {
    await render();
    await search("不存在的设置");
    expect(results()).toHaveLength(0);
    expect(container.textContent).toContain("没有找到");
    expect(container.querySelectorAll(".wb-settings-nav button")).toHaveLength(3);
    const clear = [...container.querySelectorAll("button")].find(b => b.textContent === "清除搜索")!;
    await act(async () => clear.click());
    expect(visiblePage()?.dataset.settingsSection).toBe("外观与常规");
  });
  it("旧分类入口仍能跳转，重复请求会重新定位", async () => {
    await render();
    await act(async () => requestSettingsSection("外观"));
    expect(visiblePage()?.dataset.settingsSection).toBe("外观与常规");
    expect(getSettingsRequest()?.section).toBe("外观");
    await act(async () => requestSettingsSection("编辑器"));
    expect(visiblePage()?.dataset.settingsSection).toBe("编辑器");
    expect(visiblePage()?.className).toContain("wb-settings-flash");
  });
  it("切换分类及搜索不会重挂控件或丢弃输入草稿", async () => {
    await render();
    const font = container.querySelector<HTMLInputElement>("#font input")!;
    font.value = "Consolas";
    const editor = [...container.querySelectorAll<HTMLButtonElement>(".wb-settings-nav button")].find(b => b.textContent === "编辑器")!;
    await act(async () => editor.click());
    await search("版本");
    await search("");
    expect(visiblePage()?.dataset.settingsSection).toBe("编辑器");
    expect(container.querySelector("#font input")).toBe(font);
    expect(font.value).toBe("Consolas");
  });
  it("宽窗切分类会清掉残留的跳转请求", async () => {
    await render();
    await act(async () => requestSettingsSection("编辑器"));
    expect(getSettingsRequest()?.section).toBe("编辑器");
    const about = [...container.querySelectorAll<HTMLButtonElement>(".wb-settings-nav button")].find(b => b.textContent === "关于")!;
    await act(async () => about.click());
    expect(getSettingsRequest()).toBeNull();
  });
  it("返回搜索结果后焦点回到搜索框", async () => {
    await render(); await search("字体");
    await act(async () => results()[0].click());
    const back = [...container.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "返回搜索结果")!;
    await act(async () => back.click());
    expect(document.activeElement).toBe(container.querySelector<HTMLInputElement>('[aria-label="搜索设置"]'));
  });
});
