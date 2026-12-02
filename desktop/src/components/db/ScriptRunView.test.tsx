// @vitest-environment jsdom
import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { SqlBatch, SqlTab } from "../../lib/dbStore";

const mocks = vi.hoisted(() => {
  // jsdom 没有 queryCommandSupported：本组件的依赖链会把 monaco 顺手拉进来，
  // 缺这个方法会在 import 阶段就炸（其它 db 组件测试同样处理）。
  const doc = document as unknown as { queryCommandSupported?: () => boolean };
  if (typeof doc.queryCommandSupported !== "function") doc.queryCommandSupported = () => false;
  return { download: vi.fn() };
});
vi.mock("../../lib/resultExport", () => ({ downloadText: mocks.download, guessTable: () => "T" }));
// 设置面板要去 store 拿连接环境；这个用例只关心回执本身
vi.mock("../../lib/dbStore", () => ({ connOf: () => ({ env: "dev", name: "测试库" }) }));
vi.mock("../ui/toast", () => ({ toast: vi.fn() }));
// 设置面板不是这条用例的对象（它自己引 Modal / 连接环境，会把整个编辑器拉进 jsdom）
vi.mock("./ScriptRunSettings", () => ({ ScriptRunSettings: () => null }));

import { ScriptRunView } from "./ScriptRunView";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const COUNT = 5000;
const FAILED = [1203, 1204, 2847, 3902, 4100, 4888];

function fakeBatch(): SqlBatch {
  const statements = Array.from({ length: COUNT }, (_, i) => ({
    index: i + 1,
    sql: i % 9 === 0 ? `alter table BD_MATERIAL add (C_${i} number)` : `insert into BD_MATERIAL_B (PK) values ('${i}')`,
    startLine: i * 3 + 1,
  }));
  const steps = statements.map((s) => ({
    index: s.index,
    ms: s.index === 2101 ? 884 : s.index === 418 ? 1204 : s.index === 2847 ? 612 : 4,
    ok: !FAILED.includes(s.index),
    ...(FAILED.includes(s.index) ? { error: `ORA-00001: 违反唯一约束条件 (AIER633.PK_BD_MATERIAL_B) 第 ${s.index} 条` } : {}),
  }));
  return {
    id: 7, statements, completed: COUNT, activeIndex: null, status: "failed",
    script: { onError: "ignore", commitEvery: 0, startedAt: 0, endedAt: 4900, ok: COUNT - FAILED.length, failed: FAILED.length, steps },
  };
}

const fakeTab = { id: "t1", title: "移动端补丁.sql", results: [] } as unknown as SqlTab;

async function render(node: ReactElement) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(node));
  return { host, done: async () => { await act(async () => root.unmount()); host.remove(); } };
}

afterEach(() => { mocks.download.mockClear(); });

/**
 * 🔴 5,000 条脚本：明细只渲染可见的那十几行。
 *
 * 这条守的是「DOM 行数不随语句数增长」——不是看代码，是数渲染出来的元素。
 * 失败表的行数也是同一类判据：默认 4 行，「展开全部」后才给全量。
 */
it("5,000 条脚本的明细只渲染可见行", async () => {
  const view = await render(<ScriptRunView tab={fakeTab} batch={fakeBatch()} />);
  try {
    const rows = view.host.querySelectorAll(".dbsr-row");
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(25);
    // 默认「异常」只列失败与慢语句（6 失败 + 2 慢 = 8 行），仍然是全量账本里的子集
    expect(view.host.textContent).toContain("失败与 >500ms 的慢语句 · 8 条");
  } finally { await view.done(); }
});

it("失败表默认 4 行，展开后给全量；导出走 .sql 纯文本", async () => {
  const view = await render(<ScriptRunView tab={fakeTab} batch={fakeBatch()} />);
  try {
    const table = view.host.querySelector(".dbsr-table")!;
    expect(table.querySelectorAll("tbody tr").length).toBe(4);
    const expand = [...view.host.querySelectorAll("button")].find(b => b.textContent === "展开全部")!;
    await act(async () => expand.click());
    expect(table.querySelectorAll("tbody tr").length).toBe(FAILED.length);

    const exportBtn = [...view.host.querySelectorAll("button")].find(b => b.textContent === "导出失败语句")!;
    await act(async () => exportBtn.click());
    expect(mocks.download).toHaveBeenCalledTimes(1);
    const [name, text, mime, bom] = mocks.download.mock.calls[0];
    expect(String(name)).toContain("失败语句.sql");
    expect(String(text)).toContain("第 1203 条");
    expect(mime).toBe("text/plain");
    // `.sql` 不能带 BOM：脚本头部多一个不可见字符，跑起来就是语法错
    expect(bom).toBe(false);
  } finally { await view.done(); }
});

it("明细切「全部」仍只渲染可见行", async () => {
  const view = await render(<ScriptRunView tab={fakeTab} batch={fakeBatch()} />);
  try {
    const all = [...view.host.querySelectorAll("button")].find(b => b.textContent === "全部")!;
    await act(async () => all.click());
    expect(view.host.querySelectorAll(".dbsr-row").length).toBeLessThan(25);
    expect(view.host.textContent).toContain("共 5000 条");
    // 撑高容器仍是全量高度：滚动条长度对得上 5,000 条，而不是只有可见的十几行
    const spacer = view.host.querySelector<HTMLElement>(".dbsr-rows > div");
    expect(spacer?.style.height).toBe(`${COUNT * 26}px`);
  } finally { await view.done(); }
});
