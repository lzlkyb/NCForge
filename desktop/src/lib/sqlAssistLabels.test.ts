import { describe, expect, it } from "vitest";
import { columnCompletionLabel, columnTableHint, joinLabelParts, listDisplayName } from "./sqlAssistLabels";

describe("字段补全主行文案", () => {
  it("中文名在前、类型在后；单表不重复表名", () => {
    expect(columnCompletionLabel({ name: "vbillcode", zh: "应收发票号", full: "VARCHAR2(30)", table: "ar_recbill_b" }))
      .toEqual({ label: "vbillcode", description: "应收发票号 · VARCHAR2(30)" });
  });

  it("限定前缀就是表本名时不重复表名", () => {
    expect(columnCompletionLabel({ name: "vbillcode", zh: "应收发票号", full: "VARCHAR2(30)", qualifier: "m", alias: "M", table: "m" }))
      .toEqual({ label: "m.vbillcode", description: "应收发票号 · VARCHAR2(30)" });
  });

  it("别名不是表本名时提示一次短表名，类型仍在最后", () => {
    expect(columnCompletionLabel({ name: "vbillcode", zh: "应收发票号", full: "VARCHAR2(30)", qualifier: "b", alias: "b", table: "bd_material" }))
      .toEqual({ label: "b.vbillcode", description: "应收发票号 · bd_material · VARCHAR2(30)" });
  });

  it("没有中文名时退回类型；什么都没有时不给空说明", () => {
    expect(columnCompletionLabel({ name: "ts", full: "DATE" })).toEqual({ label: "ts", description: "DATE" });
    expect(columnCompletionLabel({ name: "ts" })).toEqual({ label: "ts", description: undefined });
  });

  it("首尾空白不进入文案", () => {
    expect(columnCompletionLabel({ name: "vbillcode", zh: " 应收发票号 ", full: " VARCHAR2(30) " }))
      .toEqual({ label: "vbillcode", description: "应收发票号 · VARCHAR2(30)" });
  });
});

describe("表名提示与拼接", () => {
  it("别名与表本名大小写不同不算不同", () => {
    expect(columnTableHint("M", "m")).toBe("");
    expect(columnTableHint("b", "bd_material")).toBe("bd_material");
    expect(columnTableHint(null, "bd_material")).toBe("");
    expect(columnTableHint("b", null)).toBe("");
  });

  it("joinLabelParts 丢掉空段并用中点分隔", () => {
    expect(joinLabelParts("中文", "", null, "TYPE")).toBe("中文 · TYPE");
    expect(joinLabelParts()).toBe("");
  });

  it("列表显示名去掉括号补充，保留其余内容", () => {
    expect(listDisplayName("物料基础档案主数据（含多组织扩展、辅助属性）")).toBe("物料基础档案主数据");
    expect(listDisplayName("客户档案(信用额度)")).toBe("客户档案");
    expect(listDisplayName(" 订单主表 ")).toBe("订单主表");
    expect(listDisplayName("（只有括号）")).toBe("（只有括号）");
    expect(listDisplayName("")).toBe("");
    expect(listDisplayName(null)).toBe("");
  });
});