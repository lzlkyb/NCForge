import type { ColumnInfo, ColumnKey, ColumnMeta } from "./dbApi";
import { analyzeSql } from "./sqlScope";
import { sqlWordKind } from "./sqlLex";
import { findTopWord, hasTopWord, isWord, splitTop, tokenize, type Token } from "./sqlTokens";
import type { SqlBusinessMetadata } from "./sqlBusiness";

type Source = { table: string; qualifier: string };
type Projection = { sources: Source[]; items: Token[][]; mergedJoin: boolean };
export type ResultKey = Omit<ColumnKey, "kind"> & { kind: ColumnKey["kind"] | "NC" };
export interface ResultColumnKeys { source: string; keys: ResultKey[] }

const physicalName = /^[a-z][\w$#]*(?:\.[a-z][\w$#]*)?$/i;
const normalized = (text: string) => text.startsWith('"') ? text.slice(1, -1).replace(/""/g, '"') : text.toUpperCase();
const identifier = (token: Token | undefined) => token?.kind === "word" || token?.kind === "quoted";

export function keyProjection(sql: string, schema?: string): Projection | null {
  if (sql.length > 200_000) return null;
  const tokens = tokenize(sql);
  if (tokens[tokens.length - 1]?.text === ";") tokens.pop();
  if (!isWord(tokens[0], "SELECT") || tokens.some(token => token.depth === 0 && [";", "@"].includes(token.text))
    || hasTopWord(tokens, ["UNION", "INTERSECT", "MINUS", "EXCEPT", "PIVOT", "UNPIVOT", "MODEL", "MATCH_RECOGNIZE"])) return null;
  const from = findTopWord(tokens, "FROM");
  if (from < 2) return null;
  const analysis = analyzeSql(sql, "plsql");
  const scope = analysis.scopes.find(scope => !scope.region.parent);
  if (!scope?.sources.length || scope.sources.length > 8) return null;
  const sources = scope.sources.map(source => {
    const ref = source.tableRef;
    const table = ref && physicalName.test(ref) ? ref.includes(".") || !schema ? ref : `${schema}.${ref}` : "";
    return {
      table: physicalName.test(table) ? table.toUpperCase() : "",
      qualifier: normalized(source.aliasRef ?? source.nameRef ?? source.name),
    };
  });
  const first = isWord(tokens[1], "DISTINCT") || isWord(tokens[1], "ALL") || isWord(tokens[1], "UNIQUE") ? 2 : 1;
  return { sources, items: splitTop(tokens.slice(first, from)), mergedJoin: hasTopWord(tokens.slice(from), ["NATURAL", "USING"]) };
}

function columnPath(tokens: Token[]): { column: string; qualifier?: string; owner?: string } | null {
  if (!tokens.length || tokens.length > 5 || tokens.length % 2 !== 1
    || !tokens.every((token, index) => index % 2 ? token.text === "." : identifier(token))) return null;
  const last = tokens[tokens.length - 1];
  if (last.kind === "word" && (sqlWordKind(last.text, "plsql") === "keyword"
    || /^(CURRENT_DATE|CURRENT_TIMESTAMP|LOCALTIMESTAMP|SESSIONTIMEZONE|DBTIMEZONE|USER|UID|NEXTVAL|CURRVAL)$/i.test(last.text))) return null;
  return { column: normalized(last.text), qualifier: tokens.length > 1 ? normalized(tokens[tokens.length - 3].text) : undefined,
    owner: tokens.length === 5 ? normalized(tokens[0].text) : undefined };
}

/** Follow the projection by result index, so duplicate output names never overwrite each other's origin. */
export function projectedColumnKeys(projection: Projection, columns: ColumnMeta[], catalog: ReadonlyMap<string, ColumnInfo[]>,
  business?: SqlBusinessMetadata | null): Array<ResultColumnKeys | undefined> {
  const { sources, items, mergedJoin } = projection;
  const qualified = (name: string) => {
    const matches = sources.filter(source => source.qualifier === name);
    return matches.length === 1 ? matches[0] : undefined;
  };
  const starSources = (item: Token[]): Source[] | undefined => {
    if (item.length === 1 && item[0].text === "*") return mergedJoin ? [] : sources;
    if (item.length === 3 && identifier(item[0]) && item[1].text === "." && item[2].text === "*") {
      const source = qualified(normalized(item[0].text));
      return source ? [source] : [];
    }
    return undefined;
  };
  const soleStar = items.length === 1 ? starSources(items[0]) : undefined;
  if (soleStar?.length === 1) {
    const source = soleStar[0];
    return tableColumnKeys(columns, source.table, catalog.get(source.table), business);
  }
  const fieldsByTable = new Map([...catalog].map(([table, fields]) => [table, new Map(fields.map(field => [field.name, field]))]));
  const keysByTable = new Map([...catalog].map(([table, fields]) => {
    const keys = tableColumnKeys(fields, table, fields, business);
    return [table, new Map(fields.map((field, index) => [field.name, keys[index]]))];
  }));
  const ordered: Array<{ item: Token[] } | { source: Source; field: string }> = [];
  for (const item of items) {
    const expanded = starSources(item);
    if (!expanded) { ordered.push({ item }); continue; }
    if (!expanded.length || expanded.some(source => !catalog.get(source.table)?.length)) return [];
    for (const source of expanded) {
      for (const field of catalog.get(source.table) ?? []) ordered.push({ source, field: field.name });
    }
  }
  // Invisible fields or rewritten projections can shift ordinals. Validate all expanded names and widths first.
  if (ordered.length !== columns.length || ordered.some((part, index) => "field" in part && part.field !== columns[index].name)) return [];
  return ordered.map((part, index) => {
    if ("field" in part) return keysByTable.get(part.source.table)?.get(part.field);
    const { item } = part;
    const last = item[item.length - 1];
    const alias = item.length > 1 && identifier(last) && (isWord(item[item.length - 2], "AS") || columnPath(item.slice(0, -1)));
    const path = columnPath(alias ? item.slice(0, isWord(item[item.length - 2], "AS") ? -2 : -1) : item);
    if (!path || columns[index].name !== (alias ? normalized(last.text) : path.column)) return undefined;
    const candidates = path.qualifier ? [qualified(path.qualifier)] : mergedJoin || sources.some(source => !fieldsByTable.get(source.table)?.size)
      ? [] : sources.filter(source => fieldsByTable.get(source.table)?.has(path.column));
    const source = candidates.length === 1 ? candidates[0] : undefined;
    if (!source?.table || path.owner && source.table !== `${path.owner}.${path.qualifier}`) return undefined;
    return keysByTable.get(source.table)?.get(path.column);
  });
}

export function tableColumnKeys(columns: readonly Pick<ColumnMeta, "name">[], table: string, fields?: ColumnInfo[] | null, business?: SqlBusinessMetadata | null): Array<ResultColumnKeys | undefined> {
  if (!fields?.length) return [];
  const byName = new Map(fields.map(field => [field.name, field]));
  const primaryCount = fields.filter(field => field.pk).length;
  const shortName = table.slice(table.lastIndexOf(".") + 1).toUpperCase();
  const references = business?.relations.filter(relation => relation.kind === "NC类引用" && relation.source.toUpperCase() === shortName) ?? [];
  return columns.map(column => {
    const field = byName.get(column.name);
    if (!field) return undefined;
    const keys: ResultKey[] = [...(field.keys ?? [])];
    if (field.pk && !keys.some(key => key.kind === "P")) keys.unshift({ kind: "P", name: "", position: 0, count: primaryCount });
    for (const relation of references) {
      const index = relation.from.indexOf(field.name);
      if (index >= 0) keys.push({ kind: "NC", name: relation.id.replace(/^NC类引用:/, ""), position: index + 1,
        count: relation.from.length, targetTable: relation.target, targetColumn: relation.to[index] });
    }
    return keys.length ? { source: `${table}.${field.name}`, keys } : undefined;
  });
}

export function resultKeyLabel(key: ResultKey): string {
  const label = { P: "主键", R: "外键", U: "唯一约束", NC: "NC 引用" }[key.kind];
  const group = key.count > 1 ? `联合${label}${key.position ? ` · 第 ${key.position} / ${key.count} 列` : ""}` : label;
  const target = key.targetTable ? [key.targetOwner, key.targetTable, key.targetColumn].filter(Boolean).join(".") : undefined;
  return [group, key.name, target ? `→ ${target}` : key.kind === "R" ? "引用目标不可见" : ""].filter(Boolean).join(" · ");
}
