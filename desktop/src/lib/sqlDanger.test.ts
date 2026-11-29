import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { dangerOf, dangerousStatements } from "./sqlDanger";

describe("危险语句识别", () => {
  it("没有 WHERE 的 UPDATE / DELETE 要拦", () => {
    expect(dangerOf("update bd_material set name = 'x'")).toMatchObject({
      kind: "update-all", table: "bd_material", advisory: false,
      countSql: "select count(*) from bd_material",
    });
    expect(dangerOf("delete from bd_material")).toMatchObject({
      kind: "delete-all", table: "bd_material", advisory: false,
      countSql: "select count(*) from bd_material",
    });
  });

  it("WHERE 1=1 等同于没有 WHERE", () => {
    expect(dangerOf("delete from t where 1 = 1")).toMatchObject({ kind: "delete-all" });
    expect(dangerOf("delete from t where (1=1);")).toMatchObject({ kind: "delete-all" });
    expect(dangerOf("update t set a = 1 where 1=1")).toMatchObject({ kind: "update-all" });
  });

  it("占位条件后面跟注释也照样拦（正则在这里会漏）", () => {
    // 尾随注释让「整段文本就是 1=1」不成立；按 token 判才看得穿
    expect(dangerOf("delete from t where 1=1 -- 全表")).toMatchObject({ kind: "delete-all" });
    expect(dangerOf("update t set a = 1 where 1 = 1 /* 先清一遍 */")).toMatchObject({ kind: "update-all" });
  });

  it("占位条件不进 COUNT：它一行都筛不掉，不该多跑一次全表", () => {
    expect(dangerOf("delete from t where 1=1")).toMatchObject({ countSql: "select count(*) from t" });
    // 组合写法同样要把占位条件剔掉，否则「预估影响行数」会多跑一次带恒真条件的 COUNT
    expect(dangerOf("delete from t where 1=1 and 1=1")).toMatchObject({
      countSql: "select count(*) from t",
    });
  });

  it("占位条件被 AND / OR 拼起来仍然是全表", () => {
    // 只认「恰好 3 个 token 的 1=1」会漏掉最常被生成器写出来的两种形态。
    expect(dangerOf("delete from t where 1=1 and 1=1")).toMatchObject({ kind: "delete-all" });
    expect(dangerOf("update t set a = 1 where '1' = '1'")).toMatchObject({ kind: "update-all" });
    // `OR 1=1` 不是占位：它把后面的真实条件短路掉了，整条恒真。
    expect(dangerOf("delete from t where 1=1 or id > 0")).toMatchObject({ kind: "delete-all" });
    // 真实条件跟在 AND 后面 = 有条件，必须放过（否则每次都弹框，用户会习惯性点确认）
    expect(dangerOf("delete from t where 1=1 and id > 0")).toBeNull();
    // 括号会改变优先级：不能去掉括号再按 AND/OR 拆，否则这条会被误判成全表
    expect(dangerOf("delete from t where (1=1 or x=1) and y=2")).toBeNull();
  });

  it("子查询里的 WHERE 不算数（关键用例）", () => {
    expect(dangerOf("update t set x = (select y from s where s.id = 1)")).toMatchObject({
      kind: "update-all", table: "t", countSql: "select count(*) from t",
    });
    expect(dangerOf("delete from t where id in (select id from s where s.x = 1)")).toBeNull();
  });

  it("有真实条件的 UPDATE / DELETE 不拦", () => {
    expect(dangerOf("delete from t where id = 1")).toBeNull();
    expect(dangerOf("update bd_material m set m.name = 'x' where m.id = 1")).toBeNull();
  });

  it("带别名的目标表保留别名，COUNT 用它", () => {
    expect(dangerOf("update bd_material m set m.name = 'x'")).toMatchObject({
      table: "bd_material m",
      countSql: "select count(*) from bd_material m",
    });
    expect(dangerOf("delete from bd_material m")).toMatchObject({
      countSql: "select count(*) from bd_material m",
    });
  });

  it("DROP / TRUNCATE 只提示不拦", () => {
    expect(dangerOf("drop table bd_material")).toMatchObject({ kind: "drop", advisory: true, table: "bd_material" });
    expect(dangerOf("truncate table bd_material")).toMatchObject({ kind: "truncate", advisory: true, table: "bd_material" });
    // 非表对象也提醒，别让它悄悄删掉视图
    expect(dangerOf("drop view v_mat")).toMatchObject({ kind: "drop", table: "v_mat" });
  });

  it("查询、INSERT、PL/SQL 块不判", () => {
    expect(dangerOf("select * from t")).toBeNull();
    expect(dangerOf("insert into t (a) values (1)")).toBeNull();
    expect(dangerOf("begin update t set a = 1; end;")).toBeNull();
  });

  it("前导注释不影响识别，注释里的 WHERE 也不算", () => {
    expect(dangerOf("-- 物料主档\nupdate t set a = 1")).toMatchObject({ kind: "update-all" });
    expect(dangerOf("/* where id = 1 */ delete from t")).toMatchObject({ kind: "delete-all" });
  });

  it("可更新视图认不出目标表就放过", () => {
    expect(dangerOf("update (select a from t) set a = 1")).toBeNull();
  });

  it("批量检查保留语句序号", () => {
    const found = dangerousStatements(["select 1 from dual", "delete from t", "update t set a = 1 where id = 2"]);
    expect(found.map(f => f.index)).toEqual([1]);
    expect(found[0].sql).toBe("delete from t");
  });
});

/**
 * 前后端共用同一份用例（`desktop/fixtures/sql-danger.json`）。
 *
 * `src-tauri/src/db_guard.rs` 是这里判定逻辑的移植 —— 后端要在生产库上硬拦，
 * 所以必须有第二份实现。两份实现只要有一边漂了，用户看到的行为就会随执行入口
 * 而变（前端弹了框、后端却放行，或反过来）。
 */
describe("与 Rust 侧共用用例（fixtures/sql-danger.json）", () => {
  it("每条 fixture 的判定都一致", () => {
    const raw = readFileSync(resolve(__dirname, "../../fixtures/sql-danger.json"), "utf8");
    const doc = JSON.parse(raw) as {
      cases: { sql: string; kind?: string | null; table?: string; advisory?: boolean }[];
    };
    expect(doc.cases.length).toBeGreaterThan(0);
    for (const c of doc.cases) {
      const got = dangerOf(c.sql);
      if (!c.kind) {
        expect(got, `${JSON.stringify(c.sql)} 不该命中`).toBeNull();
        continue;
      }
      expect(got, `${JSON.stringify(c.sql)} 应命中 ${c.kind}`).not.toBeNull();
      expect(got!.kind, `${JSON.stringify(c.sql)} 的 kind`).toBe(c.kind);
      if (c.table !== undefined) expect(got!.table, `${JSON.stringify(c.sql)} 的 table`).toBe(c.table);
      if (c.advisory !== undefined) expect(got!.advisory, `${JSON.stringify(c.sql)} 的 advisory`).toBe(c.advisory);
    }
  });
});
