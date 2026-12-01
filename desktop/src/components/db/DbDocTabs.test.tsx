// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ showDocument: vi.fn(), requestCloseTab: vi.fn(), requestActivateTab: vi.fn(), requestRestoreClosedTab: vi.fn(), newConsole: vi.fn() }));
vi.mock("../../lib/dbActions", () => ({ requestActivateTab: mocks.requestActivateTab, requestCloseTab: mocks.requestCloseTab, requestRestoreClosedTab: mocks.requestRestoreClosedTab, newConsole: mocks.newConsole }));
vi.mock("../workspace/WorkbenchDock", () => ({ DockRegion: ({ children }: { children: ReactNode }) => children, useWorkbenchDock: () => ({ documentOpen: true, showDocument: mocks.showDocument, hosts: { doctabs: null } }) }));
import { DbDocTabs } from "./DbDocTabs";
import { __resetDbForTest, activateTab, closeTab, getDb, loadMeta, openSqlTab, openTableTab, patchTab, restoreClosedTab, setConns, sqlTabOf, type SqlTab } from "../../lib/dbStore";
import { dbPanelId, dbTabId } from "../../lib/dbPendingSessions";
import { dbApi, type DbConn } from "../../lib/dbApi";
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  localStorage.clear();
  __resetDbForTest();
  mocks.showDocument.mockReset();
  mocks.requestCloseTab.mockReset().mockImplementation((id: string) => { closeTab(id); return Promise.resolve(); });
  mocks.requestActivateTab.mockReset().mockImplementation((id: string) => { activateTab(id); });
  mocks.requestRestoreClosedTab.mockReset().mockImplementation((id?: string) => restoreClosedTab(id));
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); __resetDbForTest(); });
const render = () => act(() => root.render(<div role="tablist"><DbDocTabs /></div>));
const key = (id: string, value: string) => act(() => document.getElementById(dbTabId(id))!.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true })));
describe("数据库文档标签键盘规则", () => {
  it("没有打开的文档时也有「数据库」占位标签和新建控制台按钮", () => {
    render();
    const tabs = [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
    expect(tabs).toHaveLength(1);
    expect(tabs[0].textContent).toBe("数据库");
    expect(tabs[0].getAttribute("aria-controls")).toBe("dbx-panel-empty");
    expect(host.querySelector('[aria-label="新建 SQL 控制台"]')).not.toBeNull();
  });
  it("只有活动标签可Tab停靠，方向键循环并同步激活，Home/End定位", () => {
    const first = openSqlTab("c1"); const second = openSqlTab("c1"); const last = openTableTab("c1", "BD_MATERIAL");
    activateTab(first); render();
    expect([...host.querySelectorAll<HTMLElement>('[role="tab"]')].filter((tab) => tab.tabIndex === 0)).toHaveLength(1);
    key(first, "ArrowLeft"); expect(getDb().active).toBe(last); expect(document.activeElement?.id).toBe(dbTabId(last));
    key(last, "ArrowRight"); expect(getDb().active).toBe(first);
    key(first, "End"); expect(getDb().active).toBe(last);
    key(last, "Home"); expect(getDb().active).toBe(first);
    key(second, " "); expect(getDb().active).toBe(second);
    expect(document.getElementById(dbTabId(second))?.getAttribute("aria-controls")).toBe(dbPanelId(second));
    expect(mocks.showDocument).toHaveBeenCalled();
  });
  it("视图等对象沿用连接树的类别图标，同名的跨 Schema 表不借用当前视图的图标", async () => {
    const tables = vi.spyOn(dbApi, "tables").mockResolvedValue({ tables: [{ name: "ITEMS", kind: "VIEW" }] });
    const schemas = vi.spyOn(dbApi, "schemas").mockResolvedValue({ schemas: ["MAIN"], current: "MAIN", user: "MAIN" });
    const names = vi.spyOn(dbApi, "ncNames").mockResolvedValue({ names: {} });
    const cache = vi.spyOn(dbApi, "schemaCache").mockResolvedValue(null);
    try {
      const view = openTableTab("c1", "ITEMS", "data", undefined, "MAIN");
      const table = openTableTab("c1", "ITEMS", "data", undefined, "ARCHIVE");
      const fn = openTableTab("c1", "LOAD_ITEMS", "source", "FUNCTION", "MAIN");
      render();
      await act(async () => loadMeta("c1"));
      const glyph = (id: string) => document.getElementById(dbTabId(id))?.querySelector('svg[aria-hidden="true"]');
      expect(glyph(view)?.getAttribute("data-tone")).toBe("violet");
      expect(glyph(table)?.getAttribute("data-tone")).toBe("green");
      expect(glyph(fn)?.getAttribute("data-tone")).toBe("teal");
    } finally {
      tables.mockRestore(); schemas.mockRestore(); names.mockRestore(); cache.mockRestore();
    }
  });
  it("同名表以连接和文字环境区分，关闭名称包含标签名，关闭键不激活标签", async () => {
    const conn: DbConn = { id: "c1", name: "开发库", env: "dev", source: "manual", url: "", user: "u", propDs: null, autoCommit: false, note: "", hasPassword: false, engine: "java" };
    setConns([conn, { ...conn, id: "c2", name: "生产库", env: "prod" }]);
    const first = openTableTab("c1", "BD_MATERIAL"); const second = openTableTab("c2", "BD_MATERIAL");
    activateTab(first); render();
    const tab = document.getElementById(dbTabId(second))!;
    expect(tab.textContent).toContain("生产库"); expect(tab.textContent).toContain("生产");
    expect(tab.tagName).toBe("BUTTON");
    expect(tab.querySelector("button")).toBeNull();
    const close = tab.parentElement!.querySelector<HTMLButtonElement>(".wb-tab-x")!;
    expect(close.closest('[role="tab"]')).toBeNull();
    expect(close.getAttribute("aria-label")).toContain("bd_material");
    act(() => close.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true })));
    expect(getDb().active).toBe(first);
    await act(async () => close.click());
    expect(mocks.requestCloseTab).toHaveBeenCalledWith(second);
    expect(getDb().tabs.some((t) => t.id === second)).toBe(false);
  });
  it("F2/双击重命名 SQL 页签：Enter 提交、Esc 取消、留空恢复默认名", () => {
    const conn: DbConn = { id: "c1", name: "开发库", env: "dev", source: "manual", url: "", user: "u", propDs: null, autoCommit: false, note: "", hasPassword: false, engine: "java" };
    setConns([conn]);
    const id = openSqlTab("c1");
    render();
    const tab = () => document.getElementById(dbTabId(id))!;
    const input = () => host.querySelector<HTMLInputElement>(".dbx-tab-rename");
    const type = (value: string) => act(() => {
      const el = input()!;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const press = (key: string) => act(() => input()!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));

    key(id, "F2");
    expect(input()).not.toBeNull();
    expect(input()!.value).toBe("SQL 1");
    type("应收单查询");
    press("Enter");
    expect(sqlTabOf(id)?.title).toBe("应收单查询");
    expect(input()).toBeNull();
    expect(tab().textContent).toContain("应收单查询");

    key(id, "F2");
    type("");
    press("Enter");
    expect(sqlTabOf(id)?.title).toBe("SQL 1");

    act(() => tab().dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true })));
    expect(input()).not.toBeNull();
    type("未提交");
    press("Escape");
    expect(sqlTabOf(id)?.title).toBe("SQL 1");
    expect(input()).toBeNull();

    key(id, "F2");
    type("失焦提交");
    act(() => input()!.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(sqlTabOf(id)?.title).toBe("失焦提交");

    key(id, "F2");
    type("组词中");
    act(() => input()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, isComposing: true })));
    expect(input()).not.toBeNull();
    expect(sqlTabOf(id)?.title).toBe("失焦提交");
  });
  it("SQL 页签常显连接名，切换连接即时更新，生产环境补文字标记", () => {
    const conn: DbConn = { id: "c1", name: "开发库", env: "dev", source: "manual", url: "", user: "u", propDs: null, autoCommit: false, note: "", hasPassword: false, engine: "java" };
    setConns([conn, { ...conn, id: "c2", name: "主库", env: "prod" }]);
    const id = openSqlTab("c1");
    render();
    const tab = () => document.getElementById(dbTabId(id))!;
    expect(tab().textContent).toContain("SQL 1 · 开发库");
    expect(tab().querySelector(".dbx-tab-prod")).toBeNull();
    // 连接名必须跟着 connId 实时派生：写进 title 会在切换连接后过期。
    act(() => patchTab<SqlTab>(id, { connId: "c2" }));
    expect(tab().textContent).toContain("SQL 1 · 主库");
    expect(tab().querySelector(".dbx-tab-prod")?.textContent).toBe("生产");
    expect(tab().textContent).not.toContain("开发库");
    expect(tab().parentElement!.getAttribute("title")).toContain("主库");
    act(() => patchTab<SqlTab>(id, { connId: null }));
    expect(tab().textContent).toContain("SQL 1 · 未选连接");
    expect(tab().querySelector(".dbx-tab-prod")).toBeNull();
  });
});

describe("数据库标签的够得着、找得回与排序", () => {
  const menu = () => document.querySelector<HTMLElement>('[role="menu"]')!;
  const setInput = (input: HTMLInputElement, value: string) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const drag = (el: Element, type: string, dt: { effectAllowed: string; dropEffect: string; setData: ReturnType<typeof vi.fn> }) => {
    const ev = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "dataTransfer", { value: dt });
    act(() => { el.dispatchEvent(ev); });
  };
  const tabEl = (id: string) => document.getElementById(dbTabId(id))!;

  it("标签被裁掉时仍能从「所有标签」下拉里按表名搜索并激活", async () => {
    const first = openSqlTab("c1");
    const table = openTableTab("c1", "BD_MATERIAL");
    openSqlTab("c1");
    activateTab(first);
    render();
    expect(host.querySelector(".wb-tabs-scroll")).not.toBeNull();
    const trigger = host.querySelector<HTMLButtonElement>('[aria-label="所有数据库标签"]')!;
    expect(trigger.disabled).toBe(false);
    await act(async () => trigger.click());
    expect(menu().querySelectorAll('[role="menuitem"]')).toHaveLength(3);
    const input = menu().querySelector<HTMLInputElement>('input[aria-label="搜索打开的数据库标签"]')!;
    await act(async () => setInput(input, "bd_material"));
    expect(menu().querySelectorAll('[role="menuitem"]')).toHaveLength(1);
    await act(async () => menu().querySelector<HTMLButtonElement>('[role="menuitem"]')!.click());
    expect(getDb().active).toBe(table);
    expect(mocks.showDocument).toHaveBeenCalled();
  });

  it("「所有标签」显示连接名，可按连接筛出对应 SQL 页签", async () => {
    const conn: DbConn = { id: "c1", name: "开发库", env: "dev", source: "manual", url: "", user: "u", propDs: null, autoCommit: false, note: "", hasPassword: false, engine: "java" };
    setConns([conn, { ...conn, id: "c2", name: "主库", env: "prod" }]);
    const dev = openSqlTab("c1");
    const prod = openSqlTab("c2");
    activateTab(dev);
    render();
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="所有数据库标签"]')!.click());
    const rows = () => menu().querySelectorAll<HTMLElement>('[role="menuitem"]');
    expect(rows()).toHaveLength(2);
    expect(rows()[1].textContent).toContain("主库");
    const input = menu().querySelector<HTMLInputElement>('input[aria-label="搜索打开的数据库标签"]')!;
    await act(async () => setInput(input, "主库"));
    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toContain("SQL 2");
    await act(async () => rows()[0].click());
    expect(getDb().active).toBe(prod);
  });

  it("关闭后能从「最近关闭」下拉恢复草稿", async () => {
    const sql = openSqlTab("c1", "select * from t");
    closeTab(sql);
    render();
    const trigger = host.querySelector<HTMLButtonElement>('[aria-label="最近关闭的数据库标签"]')!;
    await act(async () => trigger.click());
    const item = menu().querySelector<HTMLButtonElement>('[role="menuitem"]')!;
    expect(item.textContent).toContain("SQL");
    await act(async () => item.click());
    expect(getDb().tabs.some((t) => t.id === sql)).toBe(true);
    expect(sqlTabOf(sql)?.sql).toBe("select * from t");
    expect(mocks.showDocument).toHaveBeenCalled();
  });

  it("文档面的恢复快捷键能把刚关掉的 SQL 找回来", () => {
    const sql = openSqlTab("c1", "draft");
    closeTab(sql);
    render();
    // 默认 Eclipse 方案：Ctrl+Alt+T（Ctrl+Shift+T 留给转到类型）
    const ev = new KeyboardEvent("keydown", { key: "t", ctrlKey: true, altKey: true, bubbles: true, cancelable: true });
    act(() => { window.dispatchEvent(ev); });
    expect(ev.defaultPrevented).toBe(true);
    expect(getDb().active).toBe(sql);
    expect(getDb().tabs.some((t) => t.id === sql)).toBe(true);
  });

  it("拖拽排序：插到目标前，拖到空白 /「+」落到末尾", () => {
    const a = openSqlTab("c1"), b = openTableTab("c1", "T"), c = openSqlTab("c1");
    render();
    const dt = { effectAllowed: "", dropEffect: "", setData: vi.fn() };
    drag(tabEl(c), "dragstart", dt);
    drag(tabEl(a), "dragover", dt);
    drag(tabEl(a), "drop", dt);
    expect(getDb().tabs.map((t) => t.id)).toEqual([c, a, b]);
    drag(tabEl(a), "dragstart", dt);
    drag(host.querySelector(".dbx-tabadd")!, "drop", dt);
    expect(getDb().tabs.map((t) => t.id)).toEqual([c, b, a]);
  });
});
