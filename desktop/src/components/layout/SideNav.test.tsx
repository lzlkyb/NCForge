// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { SideNav, WORKSPACE_NAV } from "./SideNav";

const h = vi.hoisted(() => ({ checkUpdate: vi.fn() }));
vi.mock("./UpdateBadge", () => ({ UpdateBadge: () => <span className="update-slot"><button aria-label="检查更新" onClick={h.checkUpdate}>v0.1.0</button></span> }));
vi.mock("./UpdateRailItem", () => ({ UpdateRailItem: () => null }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("低频日志保留页面和原快捷键位置，主导航只显示常用工作区", () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const navigate = vi.fn();
  try {
    act(() => root.render(<SideNav activeTab="logs" onNavigate={navigate} unreadCount={0} collapsed />));
    const nav = host.querySelector('nav[aria-label="主导航"]')!;
    expect([...nav.querySelectorAll("button")].map(button => button.getAttribute("aria-label"))).toEqual(["代码", "版本控制", "补丁发版", "数据库", "元数据", "FTP", "日志排查 · Ctrl+4"]);
    const release = nav.querySelector<HTMLButtonElement>('[aria-label="补丁发版"]')!;
    expect(release.textContent).toBe("补丁发版");
    act(() => release.click());
    expect(navigate).toHaveBeenCalledWith("release");
    expect(nav.querySelector('[aria-label="日志排查 · Ctrl+4"]')).not.toBeNull();
    act(() => nav.querySelector<HTMLButtonElement>('[aria-label="日志排查 · Ctrl+4"]')!.click());
    expect(navigate).toHaveBeenCalledWith("logs");
    expect(WORKSPACE_NAV[4]).toMatchObject({ key: "logs", showInRail: false, hotkey: 4 });
    expect(WORKSPACE_NAV[5]).toMatchObject({ key: "meta", hotkey: 6 });
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="数据库"]')!.click());
    expect(navigate).toHaveBeenLastCalledWith("db");
  } finally { act(() => root.unmount()); host.remove(); }
});

it("未读提示使用本版新内容语义，设置和版本按钮分别触发各自操作", () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host), navigate = vi.fn(); h.checkUpdate.mockClear();
  try {
    act(() => root.render(<SideNav activeTab="files" onNavigate={navigate} unreadCount={99} collapsed={false} />));
    const settings = host.querySelector<HTMLButtonElement>('[aria-label="设置，有本版新内容"]')!;
    expect(settings.textContent).toContain("设置");
    expect(settings.title).toContain("查看本版新内容");
    expect(settings.textContent).not.toContain("99");
    expect(settings.querySelector(".changelog-dot")).not.toBeNull();
    act(() => settings.click());
    expect(navigate).toHaveBeenCalledExactlyOnceWith("settings");
    expect(h.checkUpdate).not.toHaveBeenCalled();
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="检查更新"]')!.click());
    expect(h.checkUpdate).toHaveBeenCalledOnce();
    act(() => root.render(<SideNav activeTab="settings" onNavigate={navigate} unreadCount={0} collapsed={false} />));
    expect(host.querySelector(".changelog-dot")).toBeNull();
    expect(navigate).toHaveBeenCalledTimes(1);
  } finally { act(() => root.unmount()); host.remove(); }
});

it("方向键在模块间移动焦点，确认后才切页", () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host), navigate = vi.fn();
  try {
    act(() => root.render(<SideNav activeTab="files" onNavigate={navigate} unreadCount={0} collapsed />));
    const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>("nav button"));
    const press = (key: string) => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    buttons[0].focus();
    press("End");
    expect(document.activeElement).toBe(buttons[buttons.length - 1]);
    press("ArrowDown");
    expect(document.activeElement).toBe(buttons[0]);
    press("ArrowDown");
    expect(document.activeElement).toBe(buttons[1]);
    expect(navigate).not.toHaveBeenCalled();
    act(() => buttons[1].click());
    expect(navigate).toHaveBeenCalledWith("svn");
  } finally { act(() => root.unmount()); host.remove(); }
});

// 用户明确要求侧栏不要印快捷键（2026-11-07）：快捷键照旧生效，只是不显示。
// 用 querySelectorAll("kbd") 守住，别哪天又加回来。
it("侧栏任何形态都不再显示 Ctrl+N 提示", () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  try {
    for (const collapsed of [false, true]) {
      act(() => root.render(<SideNav activeTab="files" onNavigate={vi.fn()} unreadCount={0} collapsed={collapsed} />));
      expect(host.querySelectorAll("kbd")).toHaveLength(0);
      expect(host.textContent).not.toMatch(/Ctrl\+\d/);
    }
  } finally { act(() => root.unmount()); host.remove(); }
});
