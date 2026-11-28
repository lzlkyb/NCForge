import { scanSql } from "./sqlLex";
import { splitStatements, stmtKind } from "./sqlSplit";
import type { BoundCell } from "./dbApi";
import type { QueryParameterType } from "./dbSnippets";

const tokens = (sql: string) => scanSql(sql, "plsql").tokens;
const named = (sql: string) => tokens(sql).filter(t => t.kind === "parameter" && /^:[\p{L}_]/u.test(t.text));
const key = (text: string) => text.slice(1).toLowerCase();

export function queryParameters(sql: string): string[] {
  return [...new Set(named(sql).map(t => key(t.text)))];
}

export function canParameterizeQuery(sql: string): boolean {
  const statements = splitStatements(sql);
  const significant = tokens(sql).filter(t => !["space", "comment", "hint"].includes(t.kind));
  return statements.length === 1 && stmtKind(statements[0].text) === "query" &&
    ["SELECT", "WITH"].includes(significant[0]?.text.toUpperCase()) &&
    significant.every(t => t.kind !== "parameter" || /^:[\p{L}_]/u.test(t.text));
}

export function canReviewQuery(sql: string): boolean {
  if (!canParameterizeQuery(sql)) return false;
  const scanned = scanSql(sql, "plsql");
  if (scanned.state.mode !== "plain") return false;
  const significant = scanned.tokens.filter(t => !["space", "comment", "hint"].includes(t.kind));
  const word = (index: number) => significant[index]?.kind === "keyword" || significant[index]?.kind === "identifier"
    ? significant[index].text.toUpperCase() : "";
  return significant.every((token, i) => !(token.text === ";" && i !== significant.length - 1 ||
    word(i) === "FOR" && word(i + 1) === "UPDATE" ||
    word(0) === "WITH" && ["FUNCTION", "PROCEDURE", "UPDATE", "DELETE", "INSERT", "MERGE"].includes(word(i))));
}

/** History keeps parameter definitions so a review always asks for fresh values. */
export function queryParameterTypes(sql: string, params: readonly BoundCell[]): Record<string, QueryParameterType> | undefined {
  const bindings = named(sql);
  if (!bindings.length || bindings.length !== params.length) return undefined;
  return Object.fromEntries(bindings.map((token, i) => [
    key(token.text), params[i] === null ? "null" : typeof params[i] === "number" || typeof params[i] === "object" ? "number" : "text",
  ]));
}

/** The table grid uses positional binds. Expose only their names and types for a fresh review. */
export function reviewTableSql(sql: string, params: readonly BoundCell[]) {
  let start = 0;
  let statement = "";
  const used: BoundCell[] = [];
  for (const token of tokens(sql)) {
    if (token.kind !== "parameter") continue;
    const index = /^:([1-9]\d*)$/.exec(token.text)?.[1];
    if (!index || Number(index) > params.length) return null;
    statement += sql.slice(start, token.start) + ":filter_" + index;
    start = token.end;
    used.push(params[Number(index) - 1]);
  }
  statement += sql.slice(start);
  return canReviewQuery(statement) ? { sql: statement, parameterTypes: queryParameterTypes(statement, used) } : null;
}

export function parameterizeLiteral(sql: string, start: number, end: number, name: string): string | null {
  if (!canParameterizeQuery(sql) || !/^[a-z_][a-z0-9_]*$/i.test(name)) return null;
  const literal = tokens(sql).find(t => t.start === start && t.end === end);
  if (literal?.kind !== "string" && literal?.kind !== "number") return null;
  return sql.slice(0, start) + ":" + name + sql.slice(end);
}

export function bindQuery(sql: string, values: ReadonlyMap<string, BoundCell>) {
  let end = 0;
  const params: BoundCell[] = [];
  let statement = "";
  for (const token of named(sql)) {
    if (!values.has(key(token.text))) throw new Error("查询参数缺少值");
    params.push(values.get(key(token.text))!);
    statement += sql.slice(end, token.start) + ":" + params.length;
    end = token.end;
  }
  return { sql: statement + sql.slice(end), params };
}
