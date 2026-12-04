import { describe, expect, it } from "vitest";
import { statementBrief, statementTitle } from "./sqlStatementTitle";

describe("语句标题取紧贴的注释", () => {
  it("单行注释就是标题", () => {
    expect(statementTitle("-- 物料主档\nselect * from bd_material")).toBe("物料主档");
    expect(statementTitle("  --   期初余额  \nselect 1 from dual")).toBe("期初余额");
  });

  it("显式 name: / 名称： 前缀优先", () => {
    expect(statementTitle("-- name: 库存查询\nselect 1 from dual")).toBe("库存查询");
    expect(statementTitle("-- 名称：库存查询\nselect 1 from dual")).toBe("库存查询");
  });

  it("块注释取第一行，剥掉行首的 *", () => {
    expect(statementTitle("/* 期初余额 */\nselect 1 from dual")).toBe("期初余额");
    expect(statementTitle("/*\n * 物料主档\n * 第二行不算\n */\nselect 1 from dual")).toBe("物料主档");
  });

  it("块注释里多行只取第一行有内容的", () => {
    expect(statementTitle("/*\n\n   盘点差异\n*/\nselect 1 from dual")).toBe("盘点差异");
  });

  it("注释与语句之间有空行 = 段落说明，不做标题", () => {
    expect(statementTitle("-- 2026-11 升级脚本\n\nselect * from bd_material")).toBeNull();
    expect(statementTitle("-- 分组标题\n\n\nselect 1 from dual")).toBeNull();
  });

  // 「紧贴」只看注释结束到语句首字符之间那一段间隙。旧实现测的是注释之后的
  // **全部剩余文本**，语句体内部的空行也会让它判成「不紧贴」⇒ 多行 SQL 全丢标题。
  it("语句体内部的空行不影响标题（紧贴只看注释与语句之间的间隙）", () => {
    expect(statementTitle("-- 物料主档\nselect a,\n\n b from t")).toBe("物料主档");
    expect(statementTitle("-- 期初余额\nselect a\nfrom t\n\nwhere 1=1")).toBe("期初余额");
    expect(statementTitle("/* 盘点差异 */\nselect a,\n\n b from t")).toBe("盘点差异");
    // 语句体里有空行，但注释与语句之间**也**有空行 ⇒ 仍然不算紧贴
    expect(statementTitle("-- 段落说明\n\nselect a,\n\n b from t")).toBeNull();
  });

  it("装饰线与空注释不算标题", () => {
    expect(statementTitle("-----\nselect 1 from dual")).toBeNull();
    expect(statementTitle("-- =====\nselect 1 from dual")).toBeNull();
    expect(statementTitle("--   \nselect 1 from dual")).toBeNull();
  });

  it("没有注释就不给标题", () => {
    expect(statementTitle("select * from bd_material")).toBeNull();
    expect(statementTitle("")).toBeNull();
  });

  it("hint 注释不是标题（`/*+ ... */` 是给优化器的）", () => {
    expect(statementTitle("/*+ index(bd_material idx_code) */\nselect * from bd_material")).toBeNull();
    // 单行注释形式的 hint（`--+`）同样不算
    expect(statementTitle("--+ parallel(4)\nselect count(*) from bd_material")).toBeNull();
  });

  it("超长标题按码点截断并加省略号", () => {
    const long = `-- ${"物料主档".repeat(10)}\nselect 1 from dual`;
    const title = statementTitle(long, 6)!;
    expect([...title]).toHaveLength(7);
    expect(title.endsWith("…")).toBe(true);
  });
});

describe("语句摘要（工具条下拉大纲）", () => {
  it("压掉前导注释与换行", () => {
    expect(statementBrief("-- 说明\nselect a,\n   b from t")).toBe("select a, b from t");
    expect(statementBrief("/* 块注释 */\nselect 1 from dual")).toBe("select 1 from dual");
  });

  it("超长按字符截断", () => {
    const text = statementBrief("select aaaaaaaabbbbbbbbcccccccc from t", 10);
    expect([...text]).toHaveLength(11);
    expect(text.endsWith("…")).toBe(true);
  });
});
