// @vitest-environment jsdom
import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  patch: vi.fn(),
  columns: vi.fn(),
  indexes: vi.fn(),
  ddl: vi.fn(),
  objectDdl: vi.fn(),
  changeSchema: vi.fn(),
  rt: { status: "connected", currentSchema: "AIER633" } as { status: string; currentSchema?: string },
}));
vi.mock("../../lib/dbApi", () => ({ dbApi: { indexes: mocks.indexes, ddl: mocks.ddl, objectDdl: mocks.objectDdl } }));
vi.mock("../../lib/dbStore", () => ({
  connOf: () => ({ name: "测试库", url: "jdbc:oracle:thin:@10.0.0.1:1521/aier633" }),
  useConnRt: () => mocks.rt,
  columnsOf: mocks.columns,
  patchTab: mocks.patch,
  changeSchema: mocks.changeSchema,
  // 选择器直接给一个「已连上并有 URL」的最小状态：SqlCodeViewer 要按 URL 判方言
  useDbSelector: (sel: (s: unknown) => unknown) =>
    sel({ tabs: [], rt: {}, conns: [{ id: "c", url: "jdbc:oracle:thin:@10.0.0.1:1521/aier633" }] }),
}));
vi.mock("../../lib/dbRelations", () => ({ returnRelated: vi.fn() }));
vi.mock("../../lib/dbConfirm", () => ({ ask: vi.fn(async () => true), ensureConnected: vi.fn(async () => true) }));
vi.mock("./DbContextBar", () => ({ DbContextBar: () => null }));
vi.mock("./ImportDialog", () => ({ ImportDialog: () => null }));
vi.mock("./StructDiffDialog", () => ({ StructDiffDialog: () => null }));
vi.mock("./SourceView", () => ({ SourceView: () => null }));
vi.mock("./TableData", () => ({ TableData: () => null }));
vi.mock("./TableMoreActions", () => ({ TableMoreActions: () => null }));
vi.mock("./InsertExportDialog", () => ({ InsertExportDialog: () => null }));
import { TablePage } from "./TablePage";
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** 渲染一次，返回卸载函数（各用例共用同一套 host 清理）。 */
async function render(node: ReactElement) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(node));
  return { host, done: async () => { await act(async () => root.unmount()); host.remove(); } };
}

/**
 * 🔴 DDL 必须带「表页记着的 schema」，不能只发表名。
 *
 * 只代表名时后端只能靠会话的 `current_schema`：切过 schema 或换过引擎之后会话里那个
 * 值可能已经过期，`get_ddl` 就会去另一个方案找（ORA-31603），或者读到同名但不同的表。
 */
it("DDL 请求带表页固化的 schema", async () => {
  mocks.columns.mockResolvedValue([]);
  mocks.ddl.mockResolvedValue({ ddl: "CREATE TABLE ..." });
  const view = await render(<TablePage tab={{ id: "t", connId: "c", schema: "DEV", table: "HIS_INCOMEDATE", sub: "ddl", kind: "table" }} />);
  try {
    expect(mocks.ddl).toHaveBeenCalledWith("c", "DEV.HIS_INCOMEDATE");
  } finally { await view.done(); }
});

/** 索引页同理：`all_indexes` 按 table_owner 过滤，不带 schema 就退回会话默认值。 */
it("索引请求带表页固化的 schema", async () => {
  mocks.columns.mockResolvedValue([]);
  mocks.indexes.mockResolvedValue({ indexes: [] });
  const view = await render(<TablePage tab={{ id: "t", connId: "c", schema: "DEV", table: "HIS_INCOMEDATE", sub: "idx", kind: "table" }} />);
  try {
    expect(mocks.indexes).toHaveBeenCalledWith("c", "DEV.HIS_INCOMEDATE");
  } finally { await view.done(); }
});

/** schema 不一致时页头必须给出一键收口，而不是只说「已停用」。 */
it("schema 不一致时提供改挂与切回两个动作", async () => {
  mocks.columns.mockResolvedValue([]);
  mocks.ddl.mockResolvedValue({ ddl: "" });
  const view = await render(<TablePage tab={{ id: "t", connId: "c", schema: "DEV", table: "HIS_INCOMEDATE", sub: "data", kind: "table" }} />);
  try {
    const button = (text: string) => [...view.host.querySelectorAll("button")].find((b) => b.textContent === text);
    await act(async () => button("改挂到 AIER633")!.click());
    expect(mocks.patch).toHaveBeenCalledWith("t", { schema: "AIER633" });
    await act(async () => button("切回 DEV")!.click());
    expect(mocks.changeSchema).toHaveBeenCalledWith("c", "DEV");
  } finally { await view.done(); }
});
