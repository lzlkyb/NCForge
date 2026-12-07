// @vitest-environment jsdom
/**
 * 多结果集的接线（`dbms_sql.return_result`）。
 *
 * 驱动能取行、引擎能拼 `sets`，但如果结果区只读 `entry.rows`，用户在界面上还是
 * 只看到第一张表——这条测试盯的就是「后端给了 `sets`，界面真的用了它」：
 * ① 多于一个结果集时出小标签；
 * ② 点第二个标签换的是**列名与行**，不是同一张表换个标题。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ResultSet } from "../../lib/dbApi";
import type { RowChange } from "../../lib/dbOptimisticEdit";
import { dbApi } from "../../lib/dbApi";
import { forgetColumnZh } from "../../lib/dbColumnZh";
import type { ResultEntry, SqlTab } from "../../lib/dbStore";
import { claimCursor, closeTab, openSqlTab, patchTab, sqlTabOf, useActiveDbTab } from "../../lib/dbStore";
import { planDeepDive, relationHintOf } from "../../lib/resultRelationHint";
import { ResultPanel } from "./ResultPanel";

// 本测试验证结果集接线，错误区的跳转动作不应把 Monaco 加载到 jsdom。
vi.mock("../../lib/dbActions",()=>({openTable:vi.fn(),disconnectConn:vi.fn()}));

// 写回预览的装配要可控的 useResultSetEdit：网格键鼠编辑链在 jsdom 里又长又脆，
// hook 内部逻辑在 useResultSetEdit.test.tsx 钉，这里只钉「入口 → 弹窗 → 提交」接线。
const editMock = vi.hoisted(() => ({ useResultSetEdit: vi.fn() }));
vi.mock("../../hooks/useResultSetEdit", () => editMock);

// 「带出子表明细」只在这里装配（生成 SQL 的纯逻辑在 resultRelationHint.test.ts 里钉），
// 这里钉 UI 行为：入口出不出现、点了之后 SQL 交给谁、绝不自动执行。
vi.mock("../../lib/resultRelationHint", () => ({
  relationHintOf: vi.fn((): { table: string; count: number } | null => null),
  warmResultRelations: vi.fn(() => Promise.resolve()),
  canDeepDive: vi.fn(() => true),
  planDeepDive: vi.fn(async (): Promise<{ kind: "sql"; sql: string } | { kind: "locate"; line: number }> =>
    ({ kind: "sql", sql: "SELECT a.*, b.* FROM po_order a LEFT JOIN po_order_b b ON a.pk_order = b.pk_order" })),
}));

// ResultGrid 的虚拟滚动靠 ResizeObserver，`scrollTo` 在 jsdom 上也不存在
class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;
(HTMLElement.prototype as unknown as { scrollTo: () => void }).scrollTo = () => {};
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const set = (name: string, rows: unknown[][], hasMore = false): ResultSet => ({
  columns: [{ name, type: "VARCHAR2(10)", precision: 10, scale: 0 }],
  rows: rows as ResultSet["rows"],
  rowCount: rows.length,
  hasMore,
});

const entry = (over: Partial<ResultEntry> = {}): ResultEntry => ({
  id: "r1",
  index: 1,
  sql: "declare rc sys_refcursor; begin open rc for select ...; dbms_sql.return_result(rc); end;",
  kind: "rows",
  columns: [],
  rows: [],
  hasMore: false,
  updateCount: -1,
  ms: 21,
  ...over,
});

function tabWith(e: ResultEntry): SqlTab {
  return {
    kind: "sql",
    id: "s1",
    title: "SQL 1",
    connId: "c1",
    sql: e.sql,
    maxRows: 500,
    timeoutSec: 30,
    results: [e],
    view: e.id,
    output: [],
    plan: null,
  };
}

/** 默认「无可写回改动」的 hook 返回；行数跟传入走，其余 describe 的断言不受影响。 */
const idleEdit = (rows: unknown[][]) => ({
  edit: null,
  blocked: "",
  blockedHint: "",
  diagnostics: { reason: "", next: "", sql: "", table: "bd_material", alias: null, identity: "未确定", keys: [], missing: [], readonlyColumns: [], readonly: false, forced: false, risky: false, detail: "" },
  applyTarget: vi.fn(),
  clearTarget: vi.fn(),
  forced: false,
  count: 0,
  changes: [] as RowChange[],
  pk: ["ID"],
  addRow: vi.fn(),
  undoChange: vi.fn(),
  planError: "",
  dirty: false,
  saving: false,
  save: vi.fn(),
  reset: vi.fn(),
  rows,
  binarySqlForRow: () => null,
});

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  editMock.useResultSetEdit.mockImplementation((args: { rows: unknown[][] }) => idleEdit(args.rows));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const flush = () => act(async () => {});

async function mount(e: ResultEntry) {
  await act(async () => {
    root.render(<ResultPanel tab={tabWith(e)} height={300} />);
  });
  await flush();
}

const text = () => host.textContent ?? "";
const click = async (label: string) => {
  const btn = [...host.querySelectorAll<HTMLElement>('[role="tablist"][aria-label="结果集"] [role="tab"]')].find((b) => b.textContent?.includes(label));
  if (!btn) throw new Error(`找不到「${label}」小标签`);  await act(async () => btn!.click());
  await flush();
};

describe("ResultPanel 多结果集", () => {
  it("首次查询未指定视图时显示实际等待区域", async () => {
    const tab: SqlTab = { ...tabWith(entry()), results: [], view: null, batch: { id: 987654, status: "running", completed: 0, activeIndex: 1, statements: [{ index: 1, sql: "select * from t", startLine: 1 }] } };
    await act(async () => root.render(<ResultPanel tab={tab} height={300} />));
    expect(host.querySelector(".dbq-wait")?.textContent).toContain("正在执行查询");
  });
  it("点击输出切到日志，再点查询返回数据", async () => {
    const result = entry({ sql: "select * from bd_material" });
    const id = openSqlTab(null, result.sql);
    patchTab<SqlTab>(id, { results: [result], view: result.id, output: [{ at: 1, text: "第 1 条 · 500 行", tone: "ok" }] });
    function ConnectedPanel() {
      const tab = useActiveDbTab();
      return tab?.kind === "sql" ? <ResultPanel tab={tab} height={300} /> : null;
    }
    try {
      await act(async () => root.render(<ConnectedPanel />));
      const size = host.querySelector<HTMLSelectElement>('select[aria-label="每批行数"]')!;
      expect(size.value).toBe("500");
      await act(async () => {
        size.value = "1000";
        size.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(sqlTabOf(id)?.maxRows).toBe(1000);
      const resultTab = host.querySelector<HTMLButtonElement>(".dbx-rtab")!;
      const outputTab = [...host.querySelectorAll<HTMLButtonElement>(".dbx-rtab")].find(button => button.textContent?.includes("输出"))!;
      await act(async () => outputTab.click());
      expect(outputTab.getAttribute("aria-selected")).toBe("true");
      expect(host.querySelector(".dbx-output")?.textContent).toContain("第 1 条 · 500 行");
      expect(host.querySelector<HTMLElement>(".dbx-result-keep")?.hidden).toBe(true);
      await act(async () => resultTab.click());
      expect(host.querySelector<HTMLElement>(".dbx-output-view")?.hidden).toBe(true);
      expect(host.querySelector<HTMLElement>(".dbx-result-keep")?.hidden).toBe(false);
    } finally {
      await act(async () => { closeTab(id); });
    }
  });

  it("单查询把表名和 SQL 定位合在标签栏，不展示双栏入口", async () => {
    const onLocate = vi.fn();
    const result = entry({ sql: "select * from bd_material", startLine: 7 });
    await act(async () => root.render(<ResultPanel tab={tabWith(result)} height={300} onLocate={onLocate} />));
    const head = host.querySelector(".dbx-result-head")!;
    expect(head.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("bd_material");
    expect(head.querySelector('[aria-label="结果布局"]')).toBeNull();
    expect(host.querySelector(".dbx-result-pane-heading")).toBeNull();
    await act(async () => head.querySelector<HTMLButtonElement>('[aria-label="结果视图设置"]')!.click());
    const locate = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(button => button.textContent?.includes("定位 SQL 第 7 行"))!;
    act(() => locate.click());
    expect(onLocate).toHaveBeenCalledWith(7);
  });

  it("两个结果集：出小标签，切换后列名与行都跟着换", async () => {
    const sets = [set("A", [["1"]]), set("S", [["x"], ["y"]])];
    await mount(entry({ sets, columns: sets[0].columns, rows: sets[0].rows }));

    expect(text()).toContain("结果集 1");
    expect(text()).toContain("结果集 2");
    // 默认显示第一个
    expect(host.querySelector(".dbx-gh .nm")?.textContent).toBe("a");
    // 结果标签上的摘要报「几个结果集」，不是第一个的行数
    expect(host.querySelector(".dbx-rtab")?.textContent).toContain("2 个结果集");

    await click("结果集 2");
    const heads = [...host.querySelectorAll(".dbx-result-set-view:not([hidden]) .dbx-gh .nm")].map((e) => e.textContent);
    // 切到第二个结果集要换成它的列（不是同一张表换个标题）
    expect(heads).toEqual(["s"]);
    expect(host.querySelector('[role="tablist"][aria-label="结果集"] [aria-selected="true"]')?.textContent).toContain("结果集 2");
    expect(host.querySelector('.dbx-result-set-view:not([hidden]) .dbx-rfoot')?.textContent).toContain("已加载 2 行");
  });

  it("只有一个结果集：不出小标签，按普通结果处理", async () => {
    const sets = [set("A", [["1"]])];
    await mount(entry({ sets, columns: sets[0].columns, rows: sets[0].rows }));
    expect(host.querySelector('[role="tablist"][aria-label="结果集"]')).toBeNull();
    expect(host.querySelector(".dbx-gh .nm")?.textContent).toBe("a");
  });

  it("取到上限截断：提示调大行数重跑，且不给「加载下 N 行」", async () => {
    const sets = [set("A", [["1"]], true)];
    await mount(entry({ sets, columns: sets[0].columns, rows: sets[0].rows }));
    expect(text()).toContain("调整每批行数后重新执行");
    expect(text()).not.toContain("加载下");
  });

  it("普通查询仍给「加载下 N 行」入口（没有被多结果集改动带坏）", async () => {
    const cols = [{ name: "N", type: "NUMBER", precision: 10, scale: 0 }];
    claimCursor("c1", null, "r1");
    await mount(entry({ columns: cols, rows: [["1"]], hasMore: true }));
    expect(host.querySelector('[role="tablist"][aria-label="结果集"]')).toBeNull();
    expect(text()).toContain("加载下");
  });

  it("过期游标保留行与原因，不能继续读取其他查询的游标", async () => {
    claimCursor("c1", null, "newer-result");
    await mount(entry({ ...set("N", [[1]]), hasMore: true }));
    expect(text()).toContain("游标已失效");
    expect(text()).toContain("已加载 1 行");
    expect(text()).not.toContain("加载下");
  });

  it("已失效的结果视图回退到现有结果，并保持标签与面板关联", async () => {
    const e = entry({ ...set("N", [[1]]) });
    await act(async () => root.render(<ResultPanel tab={{ ...tabWith(e), view: "removed" }} height={300} />));
    const active = host.querySelector('[role="tablist"][aria-label="查询结果"] [aria-selected="true"]')!;
    const panel = document.getElementById(active.getAttribute("aria-controls")!)!;
    expect(active.textContent).toContain("查询 1");
    expect(panel.getAttribute("aria-labelledby")).toBe(active.id);
  });
});

/**
 * 列中文名这条链最容易被「看起来做了」骗过：接口通了、取数也返回了，
 * 但结果表没把 `zh` 传下去，表头照样显示 `VARCHAR2(40)`。
 * 所以断言落在**渲染出来的文字**上，而不是「有没有调接口」。
 */
describe("ResultPanel 列中文名", () => {
  it("表头第二行显示 NC 中文名，同时按 SQL 里的表去查", async () => {
    forgetColumnZh("c1");
    const spy = vi
      .spyOn(dbApi, "columnNamesZh")
      .mockResolvedValue({ names: { "bd_material|code": "物料编码" } });
    const cols = [{ name: "CODE", type: "VARCHAR2(40)", precision: 40, scale: 0 }];
    await mount(entry({ sql: "select * from bd_material", columns: cols, rows: [["M1"]] }));
    await flush();

    expect(spy).toHaveBeenCalledWith("c1", ["bd_material"]);
    const sub = [...host.querySelectorAll(".dbx-gh .t")].map((e) => e.textContent);
    // 中文名要显示，但类型不能丢：写 SQL 时得知道它是 VARCHAR2 还是 NUMBER
    expect(sub[0]).toBe("物料编码 · VARCHAR2(40)");
    spy.mockRestore();
  });

  it("查不到中文名时第二行退回数据类型", async () => {
    forgetColumnZh("c1");
    const spy = vi.spyOn(dbApi, "columnNamesZh").mockResolvedValue({ names: {} });
    const cols = [{ name: "CNT", type: "NUMBER", precision: 10, scale: 0 }];
    await mount(entry({ sql: "select count(*) as cnt from dual", columns: cols, rows: [["1"]] }));
    await flush();

    // 第二行空着就是白扔 17px：列名一挤只剩省略号，而类型本来就得从 tooltip 里翻
    const sub = [...host.querySelectorAll(".dbx-gh .t")].map((e) => e.textContent);
    expect(sub).toEqual(["NUMBER"]);
    expect(host.querySelector('.dbx-gh[aria-colindex="2"]')?.getAttribute('title')).toContain("NUMBER");
    spy.mockRestore();
  });
});

/**
 * 保活容器的布局契约。
 *
 * jsdom 没有排版引擎，量不出滚动条挂在哪一层，所以分两半守：
 * ① JSX 侧：非当前结果只能用 hidden 属性隐藏，且容器不得带内联 height/display——
 *    内联块盒会让 .dbx-rset 的 flex:1/min-height:0 失效，结果区撑高，
 *    滚动条从数据区跑到「编辑器 + 结果区」外框上（b37c9b3 的回归）。
 * ② CSS 侧：容器必须显式给 flex 列，且 [hidden] 要自己写 display:none——
 *    作者 display 会覆盖 UA 的 [hidden]，漏了这条所有保活视图会叠着渲染。
 */
describe("结果视图保活不破坏滚动链", () => {
  it("任意两份结果双栏展示，筛选与全选独立，切输出后返回保留视图", async () => {
    const a = entry({ id: "a", index: 1, sql: "select value from dual", ...set("VALUE", [["one"], ["two"]]) });
    const b = entry({ id: "b", index: 2, sql: "select value from dual", ...set("VALUE", [["middle"]]) });
    const c = entry({ id: "c", index: 3, sql: "select value from dual", ...set("VALUE", [["three"]]) });
    const tab: SqlTab = { ...tabWith(a), results: [a, b, c], view: "a", resultLayout: "dual", resultPair: ["a", "c"] };
    await act(async () => root.render(<ResultPanel tab={tab} height={400} />));
    const first = host.querySelector<HTMLElement>('[aria-label="查询 1 结果"]')!;
    const third = host.querySelector<HTMLElement>('[aria-label="查询 3 结果"]')!;
    expect(host.querySelector('[aria-label="查询 2 结果"]')).toBeNull();
    await act(async () => first.querySelector<HTMLButtonElement>('[aria-label="筛选已加载行"]')!.click());
    const input = first.querySelector<HTMLInputElement>('[aria-label="在结果中筛选"]')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "one"); input.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => first.querySelector<HTMLButtonElement>('[aria-label="全选结果"]')!.click());
    expect(first.querySelectorAll('[role="gridcell"][aria-selected="true"]')).toHaveLength(1);
    expect(third.querySelectorAll('[role="gridcell"][aria-selected="true"]')).toHaveLength(0);
    const ids = [...host.querySelectorAll('[role="gridcell"][id]')].map(cell => cell.id);
    expect(new Set(ids).size).toBe(ids.length);
    await act(async () => root.render(<ResultPanel tab={{ ...tab, view: "output" }} height={400} />));
    expect(first.hidden).toBe(true); expect(third.hidden).toBe(true);
    await act(async () => root.render(<ResultPanel tab={tab} height={400} />));
    expect(host.querySelector('[aria-label="查询 1 结果"]')).toBe(first);
    expect(input.value).toBe("one"); expect(first.hidden).toBe(false);
    expect(first.querySelectorAll('[role="gridcell"][aria-selected="true"]')).toHaveLength(1);
  });
  it("保活容器带类名、用 hidden 隐藏，且没有内联尺寸", async () => {
    const a = entry({ id: "r1", index: 1 });
    const b = entry({ id: "r2", index: 2, sql: "select 1 from dual" });
    const tab = { ...tabWith(a), results: [a, b], view: "r1" };
    await act(async () => root.render(<ResultPanel tab={tab} height={300} />));
    await flush();
    await act(async () => root.render(<ResultPanel tab={{ ...tab, view: "r2" }} height={300} />));
    await flush();

    const keeps = [...host.querySelectorAll<HTMLElement>(".dbx-result-keep")];
    expect(keeps).toHaveLength(2);
    expect(keeps.map((k) => k.hasAttribute("hidden"))).toEqual([true, false]);
    for (const k of keeps) { expect(k.style.height).toBe(""); expect(k.style.display).toBe(""); }
  });

  it("样式表里 .dbx-result-keep 接住高度链，并覆盖 hidden 的显示", () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../db-result-workbench.css"), "utf8");
    const rule = (selector: string) => {
      const at = css.indexOf(`${selector} {`);
      expect(at, `缺少规则 ${selector}`).toBeGreaterThanOrEqual(0);
      const open = css.indexOf("{", at);
      return css.slice(open + 1, css.indexOf("}", open)).replace(/\s+/g, "");
    };
    const keep = rule(".dbx-result-keep");
    expect(keep).toContain("display:flex");
    expect(keep).toContain("flex-direction:column");
    expect(keep).toContain("min-height:0");
    expect(rule(".dbx-result-keep[hidden]")).toContain("display:none");
  });
});

/**
 * 「带出子表明细」（结果页深挖）。
 *
 * 盯三件事：① 只认**已读到的**关系，没读到整个入口不出现（说了能联查却点不动，
 * 比不标更糟）；② 点下去生成的是联查 SQL，交给调用方填进编辑器，**不自动执行**；
 * ③ 生成不了就退回「定位原 SQL」，不硬塞一份残 SQL。
 */
describe("结果页带出子表明细", () => {
  const cols = [{ name: "PK_ORDER", type: "CHAR(20)", precision: 20, scale: 0 }];
  const dive = () => [...host.querySelectorAll<HTMLElement>("button")].find(b => b.textContent?.includes("带出子表明细"));

  it("有关系才出入口，点了把联查 SQL 交给调用方，不自动执行", async () => {
    vi.mocked(relationHintOf).mockReturnValue({ table: "po_order", count: 2 });
    const onFillSql = vi.fn();
    const result = entry({ sql: "select * from po_order", startLine: 3, columns: cols, rows: [["1"]] });
    await act(async () => root.render(<ResultPanel tab={tabWith(result)} height={300} onFillSql={onFillSql} />));
    await flush();

    expect(dive()?.textContent).toContain("带出子表明细 · 2 条关联");
    await act(async () => dive()!.click());
    await flush();
    expect(vi.mocked(planDeepDive)).toHaveBeenCalledWith({ connId: "c1", table: "po_order", line: 3 });
    expect(onFillSql).toHaveBeenCalledWith(expect.stringContaining("LEFT JOIN po_order_b"));
  });

  it("生成不了就退回定位，不填任何 SQL", async () => {
    vi.mocked(relationHintOf).mockReturnValue({ table: "po_order", count: 1 });
    vi.mocked(planDeepDive).mockResolvedValue({ kind: "locate", line: 9 });
    const onFillSql = vi.fn(), onLocate = vi.fn();
    const result = entry({ sql: "select * from po_order", startLine: 3, columns: cols, rows: [["1"]] });
    await act(async () => root.render(<ResultPanel tab={tabWith(result)} height={300} onLocate={onLocate} onFillSql={onFillSql} />));
    await flush();

    await act(async () => dive()!.click());
    await flush();
    expect(onFillSql).not.toHaveBeenCalled();
    expect(onLocate).toHaveBeenCalledWith(9);
  });

  it("没有已读到的关系：整个入口不出现", async () => {
    vi.mocked(relationHintOf).mockReturnValue(null);
    const result = entry({ sql: "select * from po_order", columns: cols, rows: [["1"]] });
    await act(async () => root.render(<ResultPanel tab={tabWith(result)} height={300} onFillSql={vi.fn()} />));
    await flush();
    expect(dive()).toBeUndefined();
  });
});

/**
 * 写回预览与「新增行」（结果页）。
 *
 * hook 内部逻辑在 useResultSetEdit.test.tsx；这里钉装配：入口出不出现、
 * 点「写回」开的是预览弹窗而不是直接执行、提交才调 save。
 */
describe("结果页写回预览与新增行", () => {
  const cols = [
    { name: "ID", type: "NUMBER", precision: 10, scale: 0 },
    { name: "CODE", type: "VARCHAR2(40)", precision: 40, scale: 0 },
  ];
  const update: RowChange = {
    kind: "update",
    row: 0,
    sql: "update bd_material set CODE = :1 where ID = :2 and CODE = :3",
    params: ["b", { number: "1" }, "a"],
    cells: [{ column: 1, before: "a", after: "b" }],
  };
  /** 可编辑结果的最小 GridEdit：装配测试只走「按钮 → 弹窗」链，不碰网格交互。 */
  const editable = () => ({
    canEdit: () => true,
    changed: new Map(),
    onEdit: vi.fn(),
    onCloneRow: vi.fn(),
    rowState: () => undefined,
    isDraftRow: () => false,
    onDeleteRow: vi.fn(),
    onRestoreRow: vi.fn(),
  });
  const buttonIn = (scope: ParentNode, label: string) =>
    [...scope.querySelectorAll<HTMLElement>("button")].find(b => b.textContent?.includes(label));

  it("有待写回改动时点「写回」开预览弹窗，提交后才调 save", async () => {
    const save = vi.fn();
    editMock.useResultSetEdit.mockReturnValue({ ...idleEdit([[1, "a"]]), edit: editable(), count: 1, changes: [update], dirty: true, save });
    const result = entry({ sql: "select * from bd_material", columns: cols, rows: [[1, "a"]] });
    await act(async () => root.render(<ResultPanel tab={tabWith(result)} height={300} />));
    await flush();

    const writeBtn = buttonIn(host, "写回 1 行")!;
    expect(writeBtn).toBeTruthy();
    await act(async () => writeBtn.click());
    await flush();
    // 就地复核先显示字段变化；SQL tab 展示实际计划，未确认不能写回。
    expect(document.body.textContent).toContain("变更复核");
    await act(async () => { buttonIn(document.body, "SQL 预览")!.click(); });
    expect(document.body.textContent).toContain("update bd_material set CODE = :1");
    expect(save).not.toHaveBeenCalled();

    await act(async () => { buttonIn(document.body, "写回 1 行")!.click(); });
    await flush();
    expect(save).toHaveBeenCalledTimes(1);
    // 只有宿主确认草稿已清空才自动收起；此处 mock 仍有待写回，允许手动关闭。
    expect(host.querySelector(".dbx-writeback-review")).not.toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="关闭复核，保留草稿"]')!.click());
    expect(host.querySelector(".dbx-writeback-review")).toBeNull();
  });

  it("「新增行」只在可编辑时出现，点了交给 hook 造草稿行", async () => {
    const addRow = vi.fn();
    editMock.useResultSetEdit.mockReturnValue({ ...idleEdit([[1, "a"]]), edit: { ...editable(), onAddRow: addRow }, addRow });
    const result = entry({ sql: "select * from bd_material", columns: cols, rows: [[1, "a"]] });
    await act(async () => root.render(<ResultPanel tab={tabWith(result)} height={300} />));
    await flush();

    const add = buttonIn(host, "新增行")!;
    expect(add).toBeTruthy();
    expect(add.querySelector('svg[aria-hidden="true"] path')).not.toBeNull();
    await act(async () => add.click());
    expect(addRow).toHaveBeenCalledTimes(1);
  });

  it("只读结果没有「新增行」，也没有写回条", async () => {
    editMock.useResultSetEdit.mockReturnValue(idleEdit([[1, "a"]]));
    const result = entry({ sql: "select * from bd_material", columns: cols, rows: [[1, "a"]] });
    await act(async () => root.render(<ResultPanel tab={tabWith(result)} height={300} />));
    await flush();
    expect(buttonIn(host, "新增行")).toBeUndefined();
    expect(host.querySelector(".dbx-writeback-bar")).toBeNull();
  });
});
