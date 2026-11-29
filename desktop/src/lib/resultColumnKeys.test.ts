import { describe, expect, it } from "vitest";
import type { ColumnInfo, ColumnKey, ColumnMeta } from "./dbApi";
import { keyProjection, projectedColumnKeys, resultKeyLabel, tableColumnKeys } from "./resultColumnKeys";

const field = (name: string, ...keys: ColumnKey[]): ColumnInfo => ({
  name, type: "NUMBER", full: "NUMBER", size: 0, nullable: false,
  pk: keys.some(key => key.kind === "P"), default: null, comment: null, zh: null, keys,
});
const primary = (name: string, position = 1, count = 1): ColumnKey => ({ kind: "P", name, position, count });
const foreign: ColumnKey = { kind: "R", name: "FK_ORDER", position: 1, count: 1, targetOwner: "FIN", targetTable: "PURCHASE", targetColumn: "ID" };
const unique: ColumnKey = { kind: "U", name: "UK_BILL", position: 1, count: 1 };
const purchase = [field("ID", primary("PK_PURCHASE", 2, 2)), field("ORG", primary("PK_PURCHASE", 1, 2)), field("BILL_NO", unique)];
const detail = [field("ID", primary("PK_DETAIL"), foreign), field("MEMO")];
const catalog = new Map([["FIN.PURCHASE", purchase], ["FIN.DETAIL", detail]]);
const columns = (...names: string[]): ColumnMeta[] => names.map(name => ({ name, type: "NUMBER", precision: 0, scale: 0 }));
const markers = (sql: string, names: string[], metadata = catalog) => {
  const projection = keyProjection(sql, "FIN");
  return projection ? projectedColumnKeys(projection, columns(...names), metadata) : [];
};

describe("结果列约束来自数据库目录", () => {
  it("显示联合主键的目录顺序、真实唯一约束和同列主外键", () => {
    const [id, org, bill] = tableColumnKeys(columns("ID", "ORG", "BILL_NO"), "FIN.PURCHASE", purchase);
    expect(resultKeyLabel(id!.keys[0])).toContain("联合主键 · 第 2 / 2 列");
    expect(resultKeyLabel(org!.keys[0])).toContain("第 1 / 2 列");
    expect(resultKeyLabel(bill!.keys[0])).toBe("唯一约束 · UK_BILL");
    const [both] = tableColumnKeys(columns("ID"), "FIN.DETAIL", detail);
    expect(both!.keys.map(key => key.kind)).toEqual(["P", "R"]);
    expect(resultKeyLabel(both!.keys[1])).toContain("FIN.PURCHASE.ID");
  });

  it("按结果列位置识别联表同名列和直接别名，表达式不继承键", () => {
    const result = markers("select p.id, d.id, p.org as org_alias, p.id+1 as id, count(*) as total from purchase p join fin.detail d on p.id=d.id group by p.id,d.id,p.org",
      ["ID", "ID", "ORG_ALIAS", "ID", "TOTAL"]);
    expect(result.map(item => item?.source)).toEqual(["FIN.PURCHASE.ID", "FIN.DETAIL.ID", "FIN.PURCHASE.ORG", undefined, undefined]);
    expect(result[1]?.keys.map(key => key.kind)).toEqual(["P", "R"]);
  });

  it("支持单表和限定星号，避开合并连接列与缺少目录证据的未限定列", () => {
    expect(markers("select p.* from purchase p join detail d on p.id=d.id", ["ID", "ORG", "BILL_NO"])[2]?.keys[0].kind).toBe("U");
    expect(markers("select * from purchase", ["ID", "ORG", "BILL_NO"])[0]?.source).toBe("FIN.PURCHASE.ID");
    expect(markers("select id from purchase join detail using(id)", ["ID"])).toEqual([undefined]);
    expect(markers("select org from purchase p join other.x x on p.id=x.id", ["ORG"])).toEqual([undefined]);
    expect(markers("select p.org from purchase p join other.x x on p.id=x.id", ["ORG"])[0]?.source).toBe("FIN.PURCHASE.ORG");
  });

  it("仅在扩展列名和位置都吻合时识别联表与混合星号", () => {
    expect(markers("select p.*, d.id from purchase p join detail d on p.id=d.id", ["ID", "ORG", "BILL_NO", "ID"])[3]?.source).toBe("FIN.DETAIL.ID");
    expect(markers("select * from purchase p join detail d on p.id=d.id", ["ID", "ORG", "BILL_NO", "ID", "MEMO"])[3]?.source).toBe("FIN.DETAIL.ID");
    expect(markers("select p.*, d.id from purchase p join detail d on p.id=d.id", ["ID", "BILL_NO", "ID"])).toEqual([]);
  });

  it("对远程表、集合查询和来源错位保持空标识", () => {
    expect(markers("select id from purchase@remote", ["ID"])).toEqual([]);
    expect(markers("select id from purchase union all select id from detail", ["ID"])).toEqual([]);
    expect(markers("select id as \"lower\" from purchase", ["lower"])[0]?.source).toBe("FIN.PURCHASE.ID");
    expect(markers("select id as \"lower\" from purchase", ["LOWER"])).toEqual([undefined]);
  });

  it("分别标注原声明主键与 NC 引用；旧目录不编造联合键位置", () => {
    const fields = [{ ...field("ID"), pk: true }, { ...field("ORG"), pk: true }];
    const [id] = tableColumnKeys(columns("ID"), "FIN.PURCHASE", fields, {
      table: "purchase", partial: false, sharedSession: false, enums: [],
      relations: [{ kind: "NC类引用", id: "NC类引用:customer", source: "PURCHASE", target: "CUSTOMER", from: ["ID"], to: ["ID"] }],
    });
    expect(id?.keys.map(resultKeyLabel)).toEqual(["联合主键", "NC 引用 · customer · → CUSTOMER.ID"]);
  });
});
