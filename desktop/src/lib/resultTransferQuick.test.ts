import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ copy: vi.fn(async () => true) }));
vi.mock("./resultTransferClipboard", () => ({ copyTransfer: mocks.copy }));
import { insertTargetIssue, quickCopyTransfer, quickCopyUsable } from "./resultTransferQuick";
import { analyzeSql } from "./sqlSource";
import { serializeTransfer, type TransferData, type TransferOptions } from "./resultTransfer";
import type { TransferFrame, TransferSource } from "./resultTransferContext";

function frame(): TransferFrame {
  return { data: { columns: ["ID", "HIDDEN", "TEXT"].map(name => ({ name, type: "VARCHAR2", precision: 0, scale: 0 })), rows: [["1", "hidden-a", "edited-a"], ["2", "hidden-b", "edited-b"], ["3", "hidden-c", "edited-c"]], originalRows: [["1", "hidden-a", "original-a"], ["2", "hidden-b", "original-b"], ["3", "hidden-c", "original-c"]] },
    order: [2, 0], visible: [2, 0], selection: { anchor: { r: 2, c: 2 }, end: { r: 0, c: 0 } }, labels: ["编号", "隐藏列", "说明"],
    source: { connId: "conn-a", resultId: "result-a", sql: "select * from T", source: "测试连接", complete: false, table: "T" } };
}
const args = () => mocks.copy.mock.calls[0] as unknown as [TransferData, TransferOptions, TransferSource, boolean];
beforeEach(() => mocks.copy.mockClear());

describe("快捷复制范围", () => {
  it("复制新增行当前值保留草稿，但不伪造其数据库原值", async () => {
    const value = frame(); value.data.originalRows = value.data.originalRows!.slice(0, 2);
    await quickCopyTransfer(value);
    expect(args()[0].rows[0][2]).toBe("edited-c");
    expect(args()[0].originalRows![0]).toEqual([]);
  });
  it("带列名复制是显式选项，单格也不会绕过表头", async () => {
    const value = frame(); value.selection = { anchor: { r: 0, c: 2 }, end: { r: 0, c: 2 } };
    await quickCopyTransfer(value, "tsv", false, undefined, { header: true });
    expect(args()[1].header).toBe("name"); expect(args()[3]).toBe(false);
    expect(serializeTransfer(args()[0], args()[1])).toContain("TEXT");
  });
  it("数据库原值读查询快照，普通复制包含本地草稿", async () => {
    const value = frame(), edits = new Map([["0:2", "draft"]]);
    await quickCopyTransfer(value, "tsv", false, edits, { original: true });
    expect(args()[0].rows[1][2]).toBe("original-a");
    mocks.copy.mockClear(); await quickCopyTransfer(value, "tsv", false, edits);
    expect(args()[0].rows[1][2]).toBe("draft");
    expect(value.data.rows[0][2]).toBe("edited-a");
  });
  it.each(["tsv", "csv", "json", "markdown", "html", "insert"] as const)("切换%s时保持选区、列顺序和编辑值", async format => {
    await quickCopyTransfer(frame(), format);
    const [data, options, source, raw] = args();
    expect(data.rows).toEqual([["3", "hidden-c", "edited-c"], ["1", "hidden-a", "edited-a"]]);
    expect(data.originalRows).toEqual([["3", "hidden-c", "original-c"], ["1", "hidden-a", "original-a"]]);
    expect(options.columnIndices).toEqual([2, 0]); expect(options.header).toBe("none");
    expect(source.connId).toBe("conn-a"); expect(source.resultId).toBe("result-a"); expect(raw).toBe(false);
    if (format === "json") expect(JSON.parse(serializeTransfer(data, options))).toEqual([{ TEXT: "edited-c", ID: "3" }, { TEXT: "edited-a", ID: "1" }]);
  });
  it("无选区时普通复制也不自动增加表头", async () => {
    const value = frame(); value.selection = null;
    await quickCopyTransfer(value, "csv");
    const [data, options] = args();
    expect(options.columnIndices).toEqual([2, 0]); expect(options.header).toBe("none");
    expect(serializeTransfer(data, { ...options, bom: false })).toBe("edited-c,3\r\nedited-a,1");
  });
  it("单格TSV使用原始完整文本，其他格式仍序列化", async () => {
    const value = frame(); value.selection = { anchor: { r: 0, c: 2 }, end: { r: 0, c: 2 } };
    value.data.rows[0][2] = "=FORMULA\tfull\ntext";
    await quickCopyTransfer(value);
    expect(args()[0].rows[0][2]).toBe("=FORMULA\tfull\ntext"); expect(args()[3]).toBe(true);
    mocks.copy.mockClear(); await quickCopyTransfer(value, "json"); expect(args()[3]).toBe(false);
  });
  it("隐藏选区端点或没有可见列时不调用剪贴板", async () => {
    const value = frame(); value.selection!.anchor.c = 1;
    expect(await quickCopyTransfer(value)).toBe(false); expect(mocks.copy).not.toHaveBeenCalled();
    value.selection = null; value.visible = [];
    expect(await quickCopyTransfer(value)).toBe(false); expect(mocks.copy).not.toHaveBeenCalled();
  });
  it("不能猜出目标表时清空INSERT映射，保留来源以提供错误反馈", async () => {
    const value = frame(); value.source.table = "表名";
    await quickCopyTransfer(value, "insert"); expect(args()[1].table).toBe(""); expect(args()[2].sql).toBe(value.source.sql);
  });
});

describe("快捷复制可用性判据", () => {
  it("IN 条件只认单列选区，多列时不可用", () => {
    const value = frame();
    expect(quickCopyUsable(value, "where")).toBe(false);
    value.selection = { anchor: { r: 0, c: 2 }, end: { r: 1, c: 2 } };
    expect(quickCopyUsable(value, "where")).toBe(true);
  });
  it("INSERT 需要有目标表，占位表名不算", () => {
    const value = frame();
    expect(quickCopyUsable(value, "insert")).toBe(true);
    value.source.table = "表名"; expect(quickCopyUsable(value, "insert")).toBe(false);
    value.source.table = undefined; expect(quickCopyUsable(value, "insert")).toBe(false);
  });
  it("多表 / 子查询 / dblink 的目标表猜不准，INSERT 不可用且原因可读", () => {
    for (const sql of [
      "select d.cwarehouseid 仓库 from aierhz.ic_onhanddim d left join aierhz.bd_supplier s on s.pk_supplier = d.cvmivenderid",
      "select x.仓库 from (select cwarehouseid 仓库 from ic_onhanddim) x",
      "select a.code from aierhz.bd_material@remote a",
    ]) {
      const analysis = analyzeSql(sql);
      const issue = insertTargetIssue(analysis);
      expect(issue, sql).toBeDefined();
      expect(issue).toContain("高级复制里指定目标表");
    }
    // 聚合 / 窗口不改变目标表口径，只是不能按行写回。
    expect(insertTargetIssue(analyzeSql("select count(*) from ic_onhanddim"))).toBeUndefined();
    expect(insertTargetIssue(analyzeSql("select pk, sum(n) over() from ic_onhanddim"))).toBeUndefined();
    expect(insertTargetIssue(analyzeSql("select pk from ic_onhanddim"))).toBeUndefined();
  });
  it("来源不可靠时即使正则抓到了表名也清空 INSERT 映射", async () => {
    const value = frame();
    value.source.tableIssue = "多表关联无法确定目标表";
    await quickCopyTransfer(value, "insert");
    expect(args()[1].table).toBe("");
  });
  it("来源不可靠时 INSERT 判据为否，判据与执行兜底一致", () => {
    const value = frame();
    value.source.tableIssue = "多表关联无法确定目标表";
    expect(quickCopyUsable(value, "insert")).toBe(false);
    expect(quickCopyUsable(value, "tsv")).toBe(true);
  });
  it("其它格式对任何选区都成立，但没有可见列时一律不可用", () => {
    const value = frame();
    for (const format of ["tsv", "csv", "json", "markdown", "html"] as const) expect(quickCopyUsable(value, format)).toBe(true);
    value.selection = null; value.visible = [];
    for (const format of ["tsv", "insert", "where"] as const) expect(quickCopyUsable(value, format)).toBe(false);
  });
});
