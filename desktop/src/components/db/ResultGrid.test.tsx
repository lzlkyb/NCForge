// @vitest-environment jsdom
import { act, createRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { applyUiDensity } from "../../lib/uiDensity";
import type { Selection } from "../../lib/dbResultTools";
import type { Cell } from "../../lib/dbApi";
import { ResultGrid, type ResultGridApi } from "./ResultGrid";
import { ContextMenu } from "../workspace/ContextMenu";
import { copyText } from "../../lib/utils";
import { toast } from "../ui/toast";

vi.mock("../ui/toast", () => ({ toast: vi.fn() }));

vi.mock("../../lib/utils", async original => ({ ...await original<typeof import("../../lib/utils")>(), copyText: vi.fn() }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
HTMLElement.prototype.scrollTo = () => {};
HTMLElement.prototype.scrollIntoView = vi.fn();
const columns=[{name:"ID",type:"NUMBER",precision:10,scale:0},{name:"NAME",type:"VARCHAR2",precision:50,scale:0}];
const rows=Array.from({length:2000},(_,i)=>[i,`名称 ${i}`]);
const order=rows.map((_,i)=>i);
let root:Root, host:HTMLDivElement;
beforeEach(()=>{vi.clearAllMocks();vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });applyUiDensity("standard");host=document.createElement("div");document.body.appendChild(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());vi.useRealTimers();host.remove();applyUiDensity("standard");});

function scrollGrid(grid: HTMLElement, top = grid.scrollTop, left = grid.scrollLeft) {
  act(() => {
    grid.scrollTop = top;
    grid.scrollLeft = left;
    grid.dispatchEvent(new Event("scroll", { bubbles: true }));
    vi.advanceTimersToNextFrame();
  });
}

function Grid({edited=vi.fn()}:{edited?:(r:number,c:number,v:Cell)=>void}) {
  const [selection,setSelection]=useState<Selection|null>({anchor:{r:500,c:1},end:{r:500,c:1}});
  return <ResultGrid columns={columns} rows={rows} order={order} sort={null} onSort={()=>{}} sel={selection?.end ?? null} onSel={(p,extend)=>setSelection(s=>({anchor:extend && s ? s.anchor : p,end:p}))} selection={selection} visible={[0,1]} frozen={["ID"]} widthOverrides={{}} onWidths={()=>{}} edit={{canEdit:c=>c===1,changed:new Map(),onEdit:edited}} />;
}

it("large vertical jumps fill the new window in the scroll event before the next frame", () => {
  act(() => root.render(<Grid />));
  const grid = host.querySelector<HTMLDivElement>('[role="grid"]')!;
  Object.defineProperty(grid, "clientHeight", { value: 200 });
  Object.defineProperty(grid, "clientWidth", { value: 400 });
  expect(host.querySelector("#dbx-cell-500-1")).toBeNull();
  act(() => { grid.scrollTop = 500 * 26; grid.dispatchEvent(new Event("scroll", { bubbles: true })); });
  expect(host.querySelector("#dbx-cell-500-1")).not.toBeNull();
  expect(host.querySelectorAll(".dbx-grow").length).toBeLessThan(40);
  const retained = host.querySelector("#dbx-cell-500-1");
  scrollGrid(grid, 500 * 26 + 1);
  expect(host.querySelector("#dbx-cell-500-1")).toBe(retained);
});

it("切密度保持首行与选区，CSS 行高、虚拟位置、键盘滚动使用同一几何",()=>{
  act(()=>root.render(<Grid />));
  const grid=host.querySelector<HTMLDivElement>('[role="grid"]')!;
  Object.defineProperty(grid,"clientHeight",{value:200});
  Object.defineProperty(grid,"clientWidth",{value:400});
  scrollGrid(grid, 500 * 26);
  expect(grid.style.getPropertyValue("--dbx-row-h")).toBe("26px");
  expect(host.querySelector<HTMLDivElement>('.dbx-grid-inner')!.style.height).toBe(`${40+2000*26}px`);
  expect(host.querySelectorAll('.dbx-grow').length).toBeLessThan(40);
  const firstIndex=host.querySelector('.dbx-grow')!.getAttribute('aria-rowindex');
  act(()=>applyUiDensity("comfortable"));
  expect(grid.scrollTop).toBe(500*30);
  expect(grid.style.getPropertyValue("--dbx-row-h")).toBe("30px");
  expect(grid.style.getPropertyValue("--dbx-head-h")).toBe("44px");
  expect(host.querySelector<HTMLDivElement>('.dbx-grid-inner')!.style.height).toBe(`${44+2000*30}px`);
  expect(host.querySelector('.dbx-grow')!.getAttribute('aria-rowindex')).toBe(firstIndex);
  expect(host.querySelector<HTMLDivElement>('[aria-rowindex="502"]')!.style.top).toBe(`${44+500*30}px`);
  expect(host.querySelector('#dbx-cell-500-1')?.getAttribute('aria-selected')).toBe("true");
  act(()=>grid.dispatchEvent(new KeyboardEvent("keydown",{key:"PageDown",bubbles:true})));
  // PageDown 按一屏能放几行翻页：clientHeight 200 / 行高 30 → 5 行（不再写死 20）
  expect(grid.scrollTop).toBe(506*30-200+44);
  scrollGrid(grid);
  expect(host.querySelector('#dbx-cell-505-1')?.getAttribute('aria-selected')).toBe("true");
  act(()=>applyUiDensity("standard"));
  expect(grid.scrollTop).toBeCloseTo((506*30-200+44)/30*26);
  expect(host.querySelector('#dbx-cell-505-1')?.getAttribute('aria-selected')).toBe("true");

  // 向上导航也要让出吸顶表头：只写 `scrollTop = y` 会把目标行藏进表头覆盖的带子里，
  // 选区框和活动格都看不见（以前只覆盖了向下那一半，所以这道断言以前不存在）。
  const head = parseFloat(grid.style.getPropertyValue("--dbx-head-h"));
  scrollGrid(grid, 700 * 26);
  act(()=>grid.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowUp",bubbles:true})));
  expect(grid.scrollTop).toBe(Math.max(0, 504 * 26 - head));
});

it("舒适密度的编辑与冻结列不改变原始行列定位，Esc 不写入",()=>{
  applyUiDensity("comfortable");const edited=vi.fn();
  act(()=>root.render(<Grid edited={edited} />));
  const grid=host.querySelector<HTMLDivElement>('[role="grid"]')!;
  scrollGrid(grid, 500 * 30);
  expect(host.querySelector<HTMLDivElement>('#dbx-cell-500-0')!.style.position).toBe("sticky");
  act(()=>grid.dispatchEvent(new KeyboardEvent("keydown",{key:"F2",bubbles:true})));
  const input=host.querySelector<HTMLInputElement>('.dbx-gedit')!;
  expect(input.value).toBe("名称 500");
  act(()=>input.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true})));
  expect(host.querySelector('.dbx-gedit')).toBeNull();
  expect(edited).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(grid);
});

it("虚拟范围仅绘制逻辑外周，活动格、冻结列、修改值和 NULL 各自保留语义",()=>{
  const cols=Array.from({length:100},(_,i)=>({name:`C${i}`,type:"VARCHAR2",precision:20,scale:0}));
  const data=Array.from({length:1000},()=>cols.map(()=>null));
  act(()=>root.render(<ResultGrid columns={cols} rows={data} order={data.map((_,i)=>i)} sort={null} onSort={()=>{}}
    sel={{r:900,c:90}} onSel={()=>{}} selection={{anchor:{r:0,c:0},end:{r:900,c:90}}}
    visible={cols.map((_,i)=>i)} frozen={["C0"]} widthOverrides={{}} onWidths={()=>{}}
    edit={{canEdit:()=>true,changed:new Map([["500:0","changed"]]),onEdit:()=>{}}} />));
  const grid=host.querySelector<HTMLDivElement>('[role="grid"]')!;
  Object.defineProperty(grid,"clientHeight",{value:200});Object.defineProperty(grid,"clientWidth",{value:400});
  scrollGrid(grid, 500 * 26, 3000);
  // 宽表裁掉屏幕外列；冻结列和横向视口中的列仍须在同一次 scroll 提交中就绪。
  expect(host.querySelectorAll('[role="columnheader"]').length).toBeLessThan(30);
  expect(host.querySelector('[role="columnheader"][aria-colindex="2"]')).not.toBeNull();
  const changed=host.querySelector<HTMLDivElement>('#dbx-cell-500-0')!;
  expect(changed.classList.contains("chg")).toBe(true);
  expect(changed.style.position).toBe("sticky");
  expect(changed.style.background).toBe("");
  expect(changed.getAttribute("data-range-edges")).toBe("left");
  const interior=host.querySelector<HTMLDivElement>('[role="gridcell"][data-cell]:not([data-range-edges])')!;
  expect(interior).not.toBeNull();expect(interior.classList.contains("null")).toBe(true);
  expect(grid.getAttribute("aria-activedescendant")).toBeNull();
  expect(host.querySelector('[role="rowheader"][data-range-heading]')).not.toBeNull();
});

function key(el: Element, value: string, options: KeyboardEventInit = {}) {
  act(()=>el.dispatchEvent(new KeyboardEvent("keydown",{key:value,bubbles:true,cancelable:true,...options})));
}

it("Ctrl+A 与左上角全选一致，不跳动滚动位置；编辑框保留全选文本", () => {
  act(() => root.render(<Grid />));
  const grid = host.querySelector<HTMLDivElement>('[role="grid"]')!;
  scrollGrid(grid, 500 * 26);
  act(() => grid.focus());
  const top = grid.scrollTop;
  key(grid, "a", { ctrlKey: true });
  const corner = host.querySelector<HTMLButtonElement>('[aria-label="全选结果"]')!;
  expect(corner.getAttribute("aria-pressed")).toBe("true"); expect(grid.scrollTop).toBe(top);
  expect(host.querySelectorAll('[role="gridcell"][aria-selected="true"]').length).toBeGreaterThan(2);
  key(grid, "c", { ctrlKey: true }); expect(copyText).toHaveBeenCalledOnce();
  const copied = vi.mocked(copyText).mock.calls[0][0].split(/\r?\n/);
  expect(copied).toHaveLength(2000); expect(copied[0]).toBe("0\t名称 0"); expect(copied[1999]).toBe("1999\t名称 1999");
  key(grid, "Home", { ctrlKey: true }); key(grid, "F2");
  const input = host.querySelector<HTMLInputElement>(".dbx-gedit")!;
  const event = new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true, cancelable: true });
  act(() => input.dispatchEvent(event)); expect(event.defaultPrevented).toBe(false);
});

it("系统复制事件能复制结果选区，编辑框仍使用原生复制", () => {
  act(() => root.render(<Grid />));
  const grid = host.querySelector<HTMLDivElement>('[role="grid"]')!;
  const event = new Event("copy", { bubbles: true, cancelable: true });
  act(() => grid.dispatchEvent(event));
  expect(event.defaultPrevented).toBe(true); expect(copyText).toHaveBeenCalledOnce();
  key(grid, "Home", { ctrlKey: true }); key(grid, "F2");
  const input = host.querySelector<HTMLInputElement>(".dbx-gedit")!;
  const textCopy = new Event("copy", { bubbles: true, cancelable: true });
  act(() => input.dispatchEvent(textCopy));
  expect(textCopy.defaultPrevented).toBe(false); expect(copyText).toHaveBeenCalledOnce();
});

it("表头提供单一 Tab 入口，键盘排序和菜单关闭后回到原表头",()=>{
  const sorted=vi.fn(), selected=vi.fn();
  function Headers() {
    const [menu,setMenu]=useState<{x:number;y:number}|null>(null);
    return <><ResultGrid columns={columns} rows={rows} order={order} sort={null} onSort={sorted}
      onHeaderMenu={(_c,x,y)=>setMenu({x,y})} sel={{r:0,c:1}} onSel={selected}
      selection={{anchor:{r:0,c:1},end:{r:0,c:1}}} visible={[0,1]} frozen={[]} widthOverrides={{}} onWidths={()=>{}} />
      {menu && <ContextMenu {...menu} items={[{label:"重排并重查",onSelect:()=>{}}]} onClose={()=>setMenu(null)} />}</>;
  }
  act(()=>root.render(<Headers />));
  const grid=host.querySelector<HTMLElement>('[role="grid"]')!;
  const headers=()=>[...host.querySelectorAll<HTMLButtonElement>('.dbx-header-action')];
  expect(headers().filter(h=>h.tabIndex===0)).toHaveLength(1);
  act(()=>grid.focus());key(grid,"ArrowUp",{altKey:true});
  expect(document.activeElement).toBe(headers()[1]);
  key(document.activeElement!,"Enter");expect(sorted).toHaveBeenLastCalledWith(1);
  key(document.activeElement!,"F10",{shiftKey:true});
  expect(document.activeElement?.getAttribute("role")).toBe("menuitem");
  key(document.activeElement!,"Escape");
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(document.activeElement).toBe(headers()[1]);
  key(document.activeElement!,"ContextMenu");
  act(()=>document.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click());
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(document.activeElement).toBe(headers()[1]);
  expect(sorted).toHaveBeenCalledTimes(1);
  key(document.activeElement!,"Home");expect(document.activeElement).toBe(headers()[0]);
  key(document.activeElement!,"ArrowDown");expect(document.activeElement).toBe(grid);
  expect(selected).toHaveBeenLastCalledWith({r:0,c:0});
  expect(HTMLElement.prototype.scrollIntoView).not.toHaveBeenCalled();
});

it("表头按键不冒泡到网格：Enter/Space 排序，Escape 不撤回单元格，输入控件不触发打字编辑",()=>{
  const sorted=vi.fn(), reset=vi.fn(), edited=vi.fn();
  function HeaderGrid() {
    const [selection,setSelection]=useState<Selection>({anchor:{r:0,c:1},end:{r:0,c:1}});
    return <ResultGrid columns={columns} rows={rows} order={order} sort={null} onSort={sorted}
      sel={selection.end} onSel={p=>setSelection({anchor:p,end:p})} selection={selection}
      visible={[0,1]} frozen={[]} widthOverrides={{}} onWidths={()=>{}}
      edit={{canEdit:()=>true,changed:new Map([["0:1","draft"]]),onEdit:edited,onResetCell:reset}} />;
  }
  act(()=>root.render(<HeaderGrid />));
  const grid=host.querySelector<HTMLElement>('[role="grid"]')!;
  const header=host.querySelector<HTMLButtonElement>('.dbx-header-action')!;
  for (const value of ["Enter"," "]) {
    const event=new KeyboardEvent("keydown",{key:value,bubbles:true,cancelable:true});
    act(()=>header.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
  }
  expect(sorted).toHaveBeenCalledTimes(2);
  const escape=new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true});
  act(()=>header.dispatchEvent(escape));
  expect(escape.defaultPrevented).toBe(true);
  expect(reset).not.toHaveBeenCalled();
  expect(edited).not.toHaveBeenCalled();
  expect(host.querySelector('.dbx-gedit')).toBeNull();

  const input=document.createElement("input");
  grid.appendChild(input);
  const typing=new KeyboardEvent("keydown",{key:"x",bubbles:true,cancelable:true});
  act(()=>input.dispatchEvent(typing));
  expect(typing.defaultPrevented).toBe(false);
  expect(edited).not.toHaveBeenCalled();
  expect(host.querySelector('.dbx-gedit')).toBeNull();
});

it("键盘跨虚拟列会显露目标，Esc 保持原绝对选区，focusActive 恢复被滚出视口的格子",()=>{
  const cols=Array.from({length:60},(_,i)=>({name:`C${i}`,type:"VARCHAR2",precision:20,scale:0}));
  const data=Array.from({length:600},(_,r)=>cols.map((_,c)=>`${r}:${c}`));
  const visible=[0,40,2,55], widths=Object.fromEntries(cols.map(c=>[c.name,180]));
  const api=createRef<ResultGridApi>();
  function VirtualGrid() {
    const [selection,setSelection]=useState<Selection>({anchor:{r:500,c:40},end:{r:500,c:40}});
    return <ResultGrid apiRef={api} columns={cols} rows={data} order={data.map((_,i)=>599-i)} sort={null} onSort={()=>{}}
      sel={selection.end} onSel={(p,extend)=>setSelection(s=>({anchor:extend?s.anchor:p,end:p}))} selection={selection}
      visible={visible} frozen={["C0"]} widthOverrides={widths} onWidths={()=>{}} />;
  }
  act(()=>root.render(<VirtualGrid />));
  const grid=host.querySelector<HTMLDivElement>('[role="grid"]')!;
  Object.defineProperty(grid,"clientHeight",{value:200});Object.defineProperty(grid,"clientWidth",{value:320});
  act(()=>api.current!.focusActive());
  expect(document.activeElement).toBe(grid);
  expect(grid.getAttribute("aria-activedescendant")).toBe("dbx-cell-500-40");
  expect(host.querySelector('#dbx-cell-500-40')?.getAttribute("data-active-cell")).not.toBeNull();
  key(grid,"ArrowUp",{altKey:true});key(document.activeElement!,"End");
  expect(document.activeElement?.getAttribute("data-column")).toBe("55");
  expect(grid.scrollLeft).toBeGreaterThan(180);
  key(document.activeElement!,"Escape");
  expect(document.activeElement).toBe(grid);
  expect(grid.getAttribute("aria-activedescendant")).toBe("dbx-cell-500-40");
  key(grid,"ArrowDown",{shiftKey:true});
  expect(host.querySelector('#dbx-cell-499-40')?.getAttribute("aria-selected")).toBe("true");
  scrollGrid(grid, 0, 0);
  expect(grid.getAttribute("aria-activedescendant")).toBeNull();
  act(()=>api.current!.focusActive());
  expect(grid.getAttribute("aria-activedescendant")).toBe("dbx-cell-499-40");
  expect(host.querySelectorAll('.dbx-grow').length).toBeLessThan(40);
});

it("Menu 键使用活动格的原始索引，空字符串和空白的展示不污染复制值",()=>{
  const data:Cell[][]=[[null,""],["~"," \t\n"]], copied=vi.mocked(copyText), menu=vi.fn();
  function Values() {
    const [selection,setSelection]=useState<Selection>({anchor:{r:1,c:1},end:{r:1,c:1}});
    return <ResultGrid columns={columns} rows={data} order={[1,0]} sort={null} onSort={()=>{}} onCellMenu={menu}
      sel={selection.end} onSel={p=>setSelection({anchor:p,end:p})} selection={selection}
      visible={[1,0]} frozen={[]} widthOverrides={{}} onWidths={()=>{}} />;
  }
  act(()=>root.render(<Values />));
  const grid=host.querySelector<HTMLElement>('[role="grid"]')!;
  expect(host.querySelector('#dbx-cell-0-0')?.getAttribute("data-value-kind")).toBe("null");
  expect(host.querySelector('#dbx-cell-0-1')?.getAttribute("data-value-kind")).toBe("empty");
  expect(host.querySelector('#dbx-cell-1-1')?.getAttribute("data-value-kind")).toBe("whitespace");
  expect(host.querySelector('#dbx-cell-1-0')?.textContent).toBe("~");
  key(grid,"ContextMenu");expect(menu.mock.calls[0].slice(0,2)).toEqual([1,1]);
  key(grid,"c",{ctrlKey:true});
  expect(copied.mock.calls[0][0]).toContain(" \t\n");
  expect(copied.mock.calls[0][0]).not.toContain("空白");
  key(grid,"ArrowDown");key(grid,"c",{ctrlKey:true});
  expect(copied.mock.calls[1][0]).toBe("");
  expect(host.querySelector('#dbx-cell-0-1')?.textContent).toBe("");
});

it("列级解码：未开启时原样显示，开启后显示明文并出编码标记",()=>{
  const HEX='7b226f72674e6f223a22313030373839227d';
  const cols=[{name:"PK",type:"VARCHAR2",precision:20,scale:0},{name:"JSON",type:"CLOB",precision:0,scale:0}];
  const data=[["1",HEX],["2",HEX]];
  const render=(decoded?:string[])=>act(()=>root.render(
    <ResultGrid columns={cols} rows={data} order={[0,1]} sort={null} onSort={()=>{}} sel={null} onSel={()=>{}}
      selection={null} visible={[0,1]} frozen={[]} widthOverrides={{}} onWidths={()=>{}} decoded={decoded} />));
  render();
  expect(host.querySelector('#dbx-cell-0-1')?.textContent).toBe(HEX);
  // 抽样判定成编码列 ⇒ 列头出小圆点（空心），提示「右键可解码」
  expect(host.querySelector('.dbx-gh .dbx-codec')).toBeTruthy();
  expect(host.querySelector('.dbx-gh .dbx-codec')?.hasAttribute('data-on')).toBe(false);
  render(["JSON"]);
  expect(host.querySelector('#dbx-cell-0-1')?.textContent).toBe('{"orgNo":"100789"}');
  expect(host.querySelector('.dbx-gh .dbx-codec')?.hasAttribute('data-on')).toBe(true);
});

/**
 * 双击只负责「编辑」。这个用例守住 0.2.1 的行为变更：不可编辑的**普通格**双击
 * 不再顺手打开详情，只说明原因并指向 F4 —— 之前双击会拉开一个 340px 的侧栏，
 * 看一眼就得手动关。显示不全的长文本格是例外，见下面两条用例：那种格在单行
 * 输入框里既改不了也看不全，双击必须落到能看全的形态上。
 */
function DetailGrid({ onDetail, hint }: { onDetail: () => void; hint?: string }) {
  const [selection, setSelection] = useState<Selection | null>({ anchor: { r: 0, c: 0 }, end: { r: 0, c: 0 } });
  return <ResultGrid columns={columns} rows={rows} order={order} sort={null} onSort={() => {}} sel={selection?.end ?? null}
    onSel={(p, extend) => setSelection(s => ({ anchor: extend && s ? s.anchor : p, end: p }))} selection={selection}
    visible={[0, 1]} frozen={["ID"]} widthOverrides={{}} onWidths={() => {}} onDetail={onDetail} blockedHint={hint}
    edit={{ canEdit: c => c === 1, changed: new Map(), onEdit: () => {} }} />;
}

it("双击不可编辑的格子只说明原因、不打开详情；F4 才是详情入口", () => {
  const detail = vi.fn();
  act(() => root.render(<DetailGrid onDetail={detail} hint="主键列不可改" />));
  act(() => { host.querySelector('#dbx-cell-0-0')!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
  expect(detail).not.toHaveBeenCalled();
  // 提示要指路，否则「双击没反应」和「双击开个窗」一样让人摸不着头脑
  expect(vi.mocked(toast)).toHaveBeenCalledWith(expect.stringContaining("F4"));
  act(() => host.querySelector<HTMLElement>('[role="grid"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "F4", bubbles: true })));
  expect(detail).toHaveBeenCalledTimes(1);
});

it("双击可编辑的格子进入编辑，既不弹提示也不开详情", () => {
  const detail = vi.fn();
  act(() => root.render(<DetailGrid onDetail={detail} hint="主键列不可改" />));
  const cell = host.querySelector("#dbx-cell-0-1")!;
  // 真实顺序：mousedown 先把它选成活动格，双击才在活动格上开编辑
  act(() => { cell.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
  act(() => { cell.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
  expect(host.querySelector(".dbx-gedit")).not.toBeNull();
  expect(detail).not.toHaveBeenCalled();
  expect(vi.mocked(toast)).not.toHaveBeenCalled();
});

/**
 * 选区批量赋值（DBeaver / Excel 的肌肉记忆）。关键在「先填满选区、再停在活动格」：
 * 直接逐个 onEdit 会让每格都进入编辑态，只有最后一格留下输入框，用户无法接着打。
 */
it("选区里直接打字：先填满整个选区，再停在活动格继续输入", () => {
  const edited = vi.fn();
  function MultiSelect() {
    const [selection, setSelection] = useState<Selection>({ anchor: { r: 0, c: 1 }, end: { r: 2, c: 1 } });
    return <ResultGrid columns={columns} rows={rows} order={order} sort={null} onSort={() => {}}
      sel={selection.end} onSel={(p, extend) => setSelection(s => ({ anchor: extend && s ? s.anchor : p, end: p }))}
      selection={selection} visible={[0, 1]} frozen={[]} widthOverrides={{}} onWidths={() => {}}
      edit={{ canEdit: c => c === 1, changed: new Map(), onEdit: edited, onEditMany: edited }} />;
  }
  act(() => root.render(<MultiSelect />));
  key(host.querySelector<HTMLElement>('[role="grid"]')!, "x");
  expect(edited).toHaveBeenCalledTimes(1);
  expect(edited.mock.calls[0][0]).toEqual([
    { row: 0, col: 1, value: "x" },
    { row: 1, col: 1, value: "x" },
    { row: 2, col: 1, value: "x" },
  ]);
  // 活动格进入编辑且值就是键入的字符：接着打不会把刚才那字冲掉
  const input = host.querySelector<HTMLInputElement>(".dbx-gedit")!;
  expect(input.value).toBe("x");
});

/**
 * Shift+Enter 大文本编辑框。「应用」只把值写回单元格编辑框、不直接提交：
 * 多一层确认是故意的——长文本改错一次的代价比多按一次 Enter 大得多。
 */
it("Shift+Enter 打开大文本编辑框：带上原值，Ctrl+Enter 应用不进提交，Esc 取消", () => {
  const edited = vi.fn();
  function TextGrid() {
    const [selection, setSelection] = useState<Selection>({ anchor: { r: 0, c: 1 }, end: { r: 0, c: 1 } });
    return <ResultGrid columns={columns} rows={rows} order={order} sort={null} onSort={() => {}}
      sel={selection.end} onSel={p => setSelection({ anchor: p, end: p })}
      selection={selection} visible={[0, 1]} frozen={[]} widthOverrides={{}} onWidths={() => {}}
      edit={{ canEdit: c => c === 1, changed: new Map(), onEdit: edited }} />;
  }
  act(() => root.render(<TextGrid />));
  const grid = host.querySelector<HTMLElement>('[role="grid"]')!;
  key(grid, "Enter", { shiftKey: true });
  // 大文本编辑框用 createPortal 挂到 body：查它要从 document 根找，不在 host 里。
  const area = document.querySelector<HTMLTextAreaElement>(".dbx-textedit-area")!;
  expect(area.value).toBe("名称 0");   // 非编辑态打开也带上原值
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, "第一行\n第二行");
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  key(area, "Enter", { ctrlKey: true });
  expect(document.querySelector(".dbx-textedit")).toBeNull();
  // 网格里那个 input 是单行控件，DOM 会把换行洗掉；但编辑态里的值是完整的——
  // 提交时交出去的必须还是两行，这一步才是「应用」的意义。
  expect(host.querySelector<HTMLInputElement>(".dbx-gedit")!.value).toBe("第一行第二行");
  key(host.querySelector<HTMLInputElement>(".dbx-gedit")!, "Enter");
  expect(edited).toHaveBeenCalledTimes(1);
  expect(edited).toHaveBeenCalledWith(0, 1, "第一行\n第二行");

  // Esc 取消：文本框里的改动被丢弃，也绝不多提交一次
  key(host.querySelector<HTMLElement>('[role="grid"]')!, "Enter", { shiftKey: true });
  const area2 = document.querySelector<HTMLTextAreaElement>(".dbx-textedit-area")!;
  expect(area2.value).toBe("名称 1");   // Enter 提交后焦点下移了一行，这回编辑的是第 2 行
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area2, "作废的改动");
    area2.dispatchEvent(new Event("input", { bubbles: true }));
  });
  key(area2, "Escape");
  expect(document.querySelector(".dbx-textedit")).toBeNull();
  expect(edited).toHaveBeenCalledTimes(1);

  // Esc 收起单元格编辑态（不提交），选区还在第 2 行；Alt+Enter 与 Shift+Enter 同效——
  // 网格层也要认这条备路（Shift+Enter 被输入法占了的键盘）。
  key(host.querySelector<HTMLInputElement>(".dbx-gedit")!, "Escape");
  expect(edited).toHaveBeenCalledTimes(1);
  key(host.querySelector<HTMLElement>('[role="grid"]')!, "Enter", { altKey: true });
  const area3 = document.querySelector<HTMLTextAreaElement>(".dbx-textedit-area")!;
  expect(area3.value).toBe("名称 1");
  key(area3, "Escape");
  expect(document.querySelector(".dbx-textedit")).toBeNull();
  expect(edited).toHaveBeenCalledTimes(1);
});

it("Ctrl+V：从活动格铺开，接住后阻止浏览器默认粘贴",()=>{
  const many=vi.fn();
  act(()=>root.render(<ResultGrid columns={columns} rows={rows} order={order} sort={null} onSort={()=>{}}
    sel={{r:5,c:0}} onSel={()=>{}} selection={{anchor:{r:5,c:0},end:{r:5,c:0}}}
    visible={[0,1]} frozen={[]} widthOverrides={{}} onWidths={()=>{}}
    edit={{canEdit:()=>true,changed:new Map(),onEdit:vi.fn(),onEditMany:many}} />));
  const grid=host.querySelector<HTMLDivElement>('[role="grid"]')!;
  const ev=new Event("paste",{bubbles:true,cancelable:true}) as ClipboardEvent;
  Object.defineProperty(ev,"clipboardData",{value:{getData:()=>"x\ty"}});
  act(()=>{grid.dispatchEvent(ev);});
  expect(ev.defaultPrevented).toBe(true);
  expect(many).toHaveBeenCalledWith([{row:5,col:0,value:"x"},{row:5,col:1,value:"y"}]);

  // 单元格输入框里的粘贴属于原生编辑：网格不能拦截，也不能再批量填一遍选区。
  many.mockClear();
  key(grid, "F2");
  const input = host.querySelector<HTMLInputElement>(".dbx-gedit")!;
  const nativePaste = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(nativePaste, "clipboardData", { value: { getData: () => "cell only" } });
  act(() => { input.dispatchEvent(nativePaste); });
  expect(nativePaste.defaultPrevented).toBe(false);
  expect(many).not.toHaveBeenCalled();
});

/**
 * 长文本的三个入口（2026-11-11 用户反馈：VARCHAR2(2000) 的报错堆栈点不出全部内容）。
 *
 * 口径按四家主流工具：双击在 PL/SQL Developer / DBeaver / DataGrip / Navicat 里都是
 * 「编辑」，所以不抢手势；长文本的双击落到多行框 / 查看器，另外格内给一个「…」按钮
 * ——PL/SQL Developer 的 cell button 就在那个位置，从那儿迁过来的人第一反应就是点它。
 */
const LONG_TEXT = `反馈传输数据失败！{"code":"0","success":true,"message":"${"回".repeat(400)}"}`;
const wideRows: Cell[][] = [[1, LONG_TEXT]];
const wideOrder = [0];

function WideGrid({ onDetail, canEdit, onSelect }: {
  onDetail?: () => void; canEdit?: (c: number) => boolean; onSelect?: (r: number, c: number) => void;
}) {
  return <ResultGrid columns={columns} rows={wideRows} order={wideOrder} sort={null} onSort={() => {}}
    sel={{ r: 0, c: 1 }} onSel={p => onSelect?.(p.r, p.c)}
    selection={{ anchor: { r: 0, c: 1 }, end: { r: 0, c: 1 } }}
    visible={[0, 1]} frozen={[]} widthOverrides={{}} onWidths={() => {}}
    onDetail={onDetail} blockedHint="只读查询模式"
    edit={{ canEdit: canEdit ?? (c => c === 1), changed: new Map(), onEdit: () => {} }} />;
}

it("双击长文本格：可编辑时打开多行大文本框，而不是单行输入框", () => {
  act(() => root.render(<WideGrid />));
  const cell = host.querySelector("#dbx-cell-0-1")!;
  act(() => { cell.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
  act(() => { cell.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
  expect(document.querySelector<HTMLTextAreaElement>(".dbx-textedit-area")!.value).toBe(LONG_TEXT);
  expect(host.querySelector(".dbx-gedit")).toBeNull();
});

it("双击不可编辑的长文本格：直接开详情，不再只是弹一句提示", () => {
  const detail = vi.fn();
  act(() => root.render(<WideGrid onDetail={detail} canEdit={() => false} />));
  act(() => { host.querySelector("#dbx-cell-0-1")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
  expect(detail).toHaveBeenCalledTimes(1);
  expect(vi.mocked(toast)).not.toHaveBeenCalled();
});

it("格内「…」按钮：只出现在显示不全的格子上，点它先落选区再开详情，不进入编辑", () => {
  const detail = vi.fn(), picked: [number, number][] = [];
  act(() => root.render(<WideGrid onDetail={detail} canEdit={() => true} onSelect={(r, c) => picked.push([r, c])} />));
  // 第一列是短数字：不该有按钮；第二列 1200 字符：有
  expect(host.querySelector("#dbx-cell-0-0 .dbx-cell-more")).toBeNull();
  const more = host.querySelector<HTMLButtonElement>("#dbx-cell-0-1 .dbx-cell-more")!;
  expect(more).not.toBeNull();
  act(() => { more.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
  act(() => { more.click(); });
  expect(picked[picked.length - 1]).toEqual([0, 1]);
  expect(detail).toHaveBeenCalledTimes(1);
  // 它只是「看」：不能顺手进入编辑态
  expect(host.querySelector(".dbx-gedit")).toBeNull();
});

it("输入法组字中的按键不能抢进编辑（Safari 只有 keyCode 229）", () => {
  act(() => root.render(<Grid />));
  const grid = host.querySelector<HTMLDivElement>('[role="grid"]')!;
  Object.defineProperty(grid, "clientHeight", { value: 200 });
  Object.defineProperty(grid, "clientWidth", { value: 400 });
  // 选区在 500 行：虚拟滚动只渲染窗口内的行，得先滚过去编辑框才会挂载。
  scrollGrid(grid, 500 * 26);
  // 对照组：普通字母要能「打字即编辑」，否则下面的断言没有意义
  act(() => { grid.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true })); });
  expect(host.querySelector(".dbx-gedit")).toBeTruthy();
  act(() => {
    host.querySelector<HTMLInputElement>(".dbx-gedit")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(host.querySelector(".dbx-gedit")).toBeNull();

  // 组字中的第一个字母：Safari 上 `isComposing` 仍是 false，只有 keyCode=229。
  // 只判 isComposing 会把中文输入法的首字母吃掉，格子里落下一个拉丁字母。
  const composing = new KeyboardEvent("keydown", { key: "a", bubbles: true });
  Object.defineProperty(composing, "keyCode", { value: 229 });
  act(() => { grid.dispatchEvent(composing); });
  expect(host.querySelector(".dbx-gedit")).toBeNull();
});

it("列头约束标记用两字母文字，不再用 12px 图形 —— 钥匙在那个尺寸被读成「C」", () => {
  const keys = [
    { source: "T.ID", keys: [{ kind: "P" as const, name: "", position: 0, count: 1 }] },
    { source: "T.NAME", keys: [{ kind: "R" as const, name: "FK_X", position: 1, count: 1 }, { kind: "U" as const, name: "", position: 1, count: 1 }] },
  ];
  act(() => root.render(<ResultGrid columns={columns} rows={rows} order={order} sort={null} onSort={() => {}}
    sel={null} onSel={() => {}} selection={null} visible={[0, 1]} frozen={[]} widthOverrides={{}} onWidths={() => {}} columnKeys={keys} />));
  expect([...host.querySelectorAll(".dbx-key-badge")].map(node => node.textContent)).toEqual(["PK", "FK", "UQ"]);
  // 标记是装饰：真正的语义在 aria-label 里，读屏不靠这两个字母
  expect(host.querySelectorAll(".dbx-column-keys svg")).toHaveLength(0);
  expect(host.querySelector(".dbx-column-keys")?.getAttribute("aria-hidden")).toBe("true");
  expect(host.querySelector(".dbx-header-action")?.getAttribute("aria-label")).toContain("主键");
});

it("列数超出 cell 预算时仍虚拟化，只有可视窗内的列进 DOM", () => {
  const cols=Array.from({length:300},(_,i)=>({name:`C${i}`,type:"VARCHAR2",precision:20,scale:0}));
  const data=Array.from({length:40},()=>cols.map(()=>"v"));
  act(()=>root.render(<ResultGrid columns={cols} rows={data} order={data.map((_,i)=>i)} sort={null} onSort={()=>{}}
    sel={null} onSel={()=>{}} selection={null} visible={cols.map((_,i)=>i)} frozen={["C0"]}
    widthOverrides={{}} onWidths={()=>{}} />));
  const grid=host.querySelector<HTMLDivElement>('[role="grid"]')!;
  Object.defineProperty(grid,"clientHeight",{value:200});Object.defineProperty(grid,"clientWidth",{value:400});
  scrollGrid(grid, 0, 6000);
  // 300 列 × 32 行 = 9600 > 预算：必须退回虚拟化，否则 DOM 会翻倍。
  const heads=host.querySelectorAll('[role="columnheader"]').length;
  expect(heads).toBeGreaterThan(3);
  expect(heads).toBeLessThan(120);
});
