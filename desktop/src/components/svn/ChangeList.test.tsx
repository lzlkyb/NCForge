// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { ChangeList } from "./ChangeList";
import { SvnFileRows } from "./SvnFileRows";
import { getSvnDraft, selectSvnPaths, syncSvnDraft } from "../../lib/svnDraft";
import { setSvnListPrefs } from "../../lib/svnListPrefs";
import { keyOf, type ChangeItem } from "../../lib/svn";
import type { LinkedProject } from "../../lib/linkedProjects";
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let dispose = () => {};
afterEach(() => dispose());
it("module selection preserves files in other modules and compares normalized paths", () => {
  const workspace = "C:/svn-module-selection";
  const items = ["A","B","Other"].map(name => ({root:workspace,path:`${workspace}/${name}.java`,rel:`${name}.java`,module:name === "Other" ? "other" : "m",letter:"M",status:"modified",revision:1,isDir:false,ignored:false} as ChangeItem));
  syncSvnDraft(workspace,items);
  const host = document.createElement("div"), root = createRoot(host); document.body.append(host);
  dispose = () => { act(() => root.unmount()); host.remove(); };
  const paint = (picked: ReadonlySet<string>) => act(() => root.render(<SvnFileRows group={{root:workspace,module:"m",items:items.slice(0,2)}} closed={false} onToggleGroup={vi.fn()} selected={null} reviewed={new Set()} picked={picked} root={workspace} busy={false} sort="path" onSelect={vi.fn()} />));
  paint(new Set(items.map(item => item.path.toUpperCase())));
  act(() => host.querySelector<HTMLInputElement>('[aria-label="选择模块 m"]')!.click());
  expect([...getSvnDraft(workspace).picked]).toEqual([items[2].path]);
  paint(getSvnDraft(workspace).picked);
  act(() => host.querySelector<HTMLInputElement>('[aria-label="选择模块 m"]')!.click());
  expect([...getSvnDraft(workspace).picked]).toEqual(items.map(item => item.path));
});
it("row Space chooses submission while arrow keys browse visible files", () => {
  const workspace = "C:/svn-list-ui", items = ["A","B"].map(name => ({root:workspace,path:`${workspace}/${name}.java`,rel:`${name}.java`,module:"m",letter:"M",status:"modified",revision:1,isDir:false,ignored:false} as ChangeItem));
  const host = document.createElement("div"), root = createRoot(host), select = vi.fn(); document.body.append(host);
  syncSvnDraft(workspace,items); setSvnListPrefs(workspace,{filter:"all",search:"",closed:[]});
  act(() => root.render(<ChangeList root={workspace} view={{groups:[{root:workspace,module:"m",items}],shown:2,total:2,ignored:0}} reviewed={new Set()} picked={getSvnDraft(workspace).picked} selected={items[0].path} loading={false} error={null} showIgnored={false} onToggleIgnored={vi.fn()} onSelect={select} />));
  dispose = () => { act(() => root.unmount()); host.remove(); };
  const rows = host.querySelectorAll<HTMLButtonElement>("[data-file-row]");
  act(() => { rows[0].focus(); rows[0].dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true})); });
  expect(document.activeElement).toBe(rows[1]); expect(select).toHaveBeenCalledWith(items[1]);
  act(() => rows[1].dispatchEvent(new KeyboardEvent("keydown",{key:" ",bubbles:true})));
  expect([...getSvnDraft(workspace).picked]).toEqual([items[0].path]);
});

it("需重审筛选只显示过期审查，重审后更新列表与数量", () => {
  const workspace = "C:/svn-outdated-ui";
  const items = ["A","B"].map(name => ({
    root:workspace,path:`${workspace}/${name}.java`,rel:`${name}.java`,module:"m",letter:"M",status:"modified",revision:1,isDir:false,ignored:false,
  } as ChangeItem));
  const view = { groups:[{ root:workspace, module:"m",items }], shown:2,total:2,ignored:0 };
  const host = document.createElement("div"), root = createRoot(host); document.body.append(host);
  dispose = () => { act(() => root.unmount()); host.remove(); };
  const outdated = new Set([keyOf(items[0].path)]);
  const paint = (reviewed = new Set<string>()) => act(() => root.render(
    <ChangeList root={workspace} view={view} reviewed={reviewed} outdated={outdated} selected={null} loading={false}
      error={null} showIgnored={false} onToggleIgnored={vi.fn()} onSelect={vi.fn()} />,
  ));
  paint();
  const chip = [...host.querySelectorAll<HTMLButtonElement>(".vc-chip")].find(button => button.textContent === "需重审1")!;
  act(() => chip.click());
  expect([...host.querySelectorAll(".vc-fn")].map(row => row.textContent)).toEqual(["A.java"]);
  paint(new Set([keyOf(items[0].path)]));
  expect(host.querySelectorAll(".vc-fn")).toHaveLength(0);
  expect(chip.textContent).toBe("需重审0");
});

it("审查进度不计构建产物：已审的 ignored 文件不算完成", () => {
  const workspace = "C:/svn-ignored-progress";
  const item = (name: string, ignored: boolean) => ({
    root:workspace,path:`${workspace}/${name}.java`,rel:`${name}.java`,module:"m",letter:"M",status:"modified",revision:1,isDir:false,ignored,
  } as ChangeItem);
  const items = [item("A", false), item("B", true)];
  const view = { groups:[{ root:workspace, module:"m",items }], shown:1,total:2,ignored:1 };
  const host = document.createElement("div"), root = createRoot(host); document.body.append(host);
  dispose = () => { act(() => root.unmount()); host.remove(); };
  const paint = (reviewed: Set<string>) => act(() => root.render(
    <ChangeList root={workspace} view={view} reviewed={reviewed} selected={null} loading={false}
      error={null} showIgnored={false} onToggleIgnored={vi.fn()} onSelect={vi.fn()} />,
  ));
  // 底部那颗「已审 done/total」：构建产物不进分母，也不该因为被标记过就进分子。
  const progress = () => [...host.querySelectorAll(".vc-chip")].map(b => b.textContent).find(t => t?.startsWith("已审"));
  paint(new Set([keyOf(items[1].path)]));
  expect(progress()).toBe("已审 0/1");
  paint(new Set([keyOf(items[0].path), keyOf(items[1].path)]));
  expect(progress()).toBe("已审 1/1");
});

it("多工程：同名录目按工程分段，折叠与组勾选都按根各管各的（F9）", () => {
  const a = "C:/svn-mp-a", b = "C:/svn-mp-b";
  const file = (root: string, name: string) => ({root,path:`${root}/${name}.java`,rel:`${name}.java`,module:"m",letter:"M",status:"modified",revision:1,isDir:false,ignored:false} as ChangeItem);
  const itemsA = [file(a,"A"),file(a,"B")], itemsB = [file(b,"C")];
  const project = (name: string, root: string): LinkedProject => ({ name, root, origin: "member", depth: 0, exported: false, classDirs: [], disabled: false, hasClasspath: true });
  syncSvnDraft(a,itemsA); syncSvnDraft(b,itemsB);
  // 首扫默认全选：清掉，从「什么都没勾」开始验勾选写对根
  selectSvnPaths(a,[]); selectSvnPaths(b,[]);
  const view = { groups:[{root:a,module:"m",items:itemsA},{root:b,module:"m",items:itemsB}], shown:3,total:3,ignored:0 };
  const host = document.createElement("div"), root = createRoot(host); document.body.append(host);
  dispose = () => { act(() => root.unmount()); host.remove(); };
  const pickedAll = () => new Set([...getSvnDraft(a).picked,...getSvnDraft(b).picked]);
  const paint = () => act(() => root.render(
    <ChangeList root={a} view={view} reviewed={new Set()} picked={pickedAll()} selected={null} loading={false}
      error={null} showIgnored={false} onToggleIgnored={vi.fn()} onSelect={vi.fn()} projects={[project("主工程",a),project("portal",b)]} />,
  ));
  paint();
  const sections = [...host.querySelectorAll<HTMLElement>(".vc-project")];
  expect(sections.map(s => s.getAttribute("aria-label"))).toEqual(["工程 主工程","工程 portal"]);
  expect(sections[0].querySelector(".vc-project-root")?.textContent).toBe(a);
  expect(sections[1].querySelector(".vc-project-root")?.textContent).toBe(b);
  // 同名模块组各自一棵，不合并（React key 撞了会直接少一行）
  expect([...host.querySelectorAll('[aria-label^="选择模块 m"]')]).toHaveLength(2);
  expect(host.querySelectorAll(".vc-file-row")).toHaveLength(3);
  // 折叠态按工程隔离：折了 A 的 m，B 的 m 还在
  const groupButtons = [...host.querySelectorAll<HTMLButtonElement>(".vc-grp")];
  act(() => groupButtons[0].click());
  expect(host.querySelectorAll(".vc-file-row")).toHaveLength(1);
  act(() => groupButtons[1].click());
  expect(host.querySelectorAll(".vc-file-row")).toHaveLength(0);
  act(() => groupButtons[0].click());
  expect(host.querySelectorAll(".vc-file-row")).toHaveLength(2); // A 重新展开，B 还折着
  act(() => groupButtons[1].click());
  expect(host.querySelectorAll(".vc-file-row")).toHaveLength(3);
  // 组勾选写归属根：B 段的组勾选框只动 B 的草稿
  act(() => sections[1].querySelector<HTMLInputElement>('[aria-label="选择模块 m"]')!.click());
  expect([...getSvnDraft(b).picked]).toEqual(itemsB.map(it => it.path));
  expect([...getSvnDraft(a).picked]).toEqual([]);
  // 行勾选同样写归属根：B 段的行只进 B 的草稿
  act(() => sections[1].querySelector<HTMLInputElement>('[aria-label="提交 C.java"]')!.click());
  expect([...getSvnDraft(b).picked]).toEqual([]);
  expect([...getSvnDraft(a).picked]).toEqual([]);
});
