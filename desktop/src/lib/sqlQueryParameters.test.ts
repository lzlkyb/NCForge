import { expect, it } from "vitest";
import { bindQuery, canParameterizeQuery, canReviewQuery, parameterizeLiteral, queryParameters, queryParameterTypes, reviewTableSql } from "./sqlQueryParameters";

it("replaces a selected literal and binds repeated names in occurrence order", () => {
  const sql = "select * from po_order where vbillcode = 'PO-01'";
  const start = sql.indexOf("'PO-01'");
  const draft = parameterizeLiteral(sql, start, sql.length, "bill_no")!;
  expect(draft).toBe("select * from po_order where vbillcode = :bill_no");
  const repeated = draft + " or code = :BILL_NO and label = q'[:ignored]' -- :ignored";
  expect(queryParameters(repeated)).toEqual(["bill_no"]);
  expect(bindQuery(repeated, new Map([["bill_no", "O'Brien"]]))).toEqual({
    sql: "select * from po_order where vbillcode = :1 or code = :2 and label = q'[:ignored]' -- :ignored",
    params: ["O'Brien", "O'Brien"],
  });
  expect(parameterizeLiteral(sql, start + 1, sql.length - 1, "bill_no")).toBeNull();
});

it("keeps scripts, writes and mixed bind formats out of the query form", () => {
  for (const sql of ["select :x from dual; delete from t", "update t set a=:x", "select :x, ? from dual", "select :x, :1 from dual"]) {
    expect(canParameterizeQuery(sql)).toBe(false);
  }
  expect(() => bindQuery("select :x from dual", new Map())).toThrow();
});

it("restores only parameter types and keeps lexical placeholders separate from literals", () => {
  const sql = "select ':1' as v from t where code = :1 and amount > :2 and id <> :2 /* :3 */";
  const review = reviewTableSql(sql, ["PRIVATE-BILL", { number: "9007199254740993" }]);
  expect(review).toEqual({
    sql: "select ':1' as v from t where code = :filter_1 and amount > :filter_2 and id <> :filter_2 /* :3 */",
    parameterTypes: { filter_1: "text", filter_2: "number" },
  });
  expect(reviewTableSql("select :2 from t", ["a"])).toBeNull();
  expect(queryParameterTypes("select :key, :nothing from dual", ["PRIVATE-BILL", null])).toEqual({ key: "text", nothing: "null" });
  expect(queryParameterTypes("select :x from t", [])).toBeUndefined();
});

it("only exposes a review for a single query without locking or a WITH write", () => {
  expect(canReviewQuery("select 'for update' from t where id = :id")).toBe(true);
  expect(canReviewQuery("with src as (select :id from dual) select * from src;")).toBe(true);
  expect(canReviewQuery("select * from t for /* lock */ update")).toBe(false);
  expect(canReviewQuery("with src as (select 1 from dual) delete from t")).toBe(false);
  expect(canReviewQuery("select 'unterminated from t")).toBe(false);
});
