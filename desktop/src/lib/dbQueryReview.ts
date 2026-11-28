import { dbSourceOf, type DbConn } from "./dbApi";
import { connectionKey, type ResultExecutionContext } from "./dbResultContext";
import type { GridLayout } from "./dbResultTools";
import type { QueryParameterType } from "./dbSnippets";
import { sqlUsageScope } from "./sqlUsage";

export interface QueryReviewSource {
  sql: string;
  connId?: string | null;
  fingerprint?: string;
  source?: string;
  schema?: string;
  parameterTypes?: Record<string, QueryParameterType>;
  layout?: GridLayout;
}

export interface QueryReviewTarget {
  connId: string;
  fingerprint: string;
  source: string;
  schema: string;
}

export interface QueryReview {
  target: QueryReviewTarget;
  sql: string;
  parameterTypes?: QueryReviewSource["parameterTypes"];
  layout?: GridLayout;
}

export const reviewFingerprint = (key: string, env?: DbConn["env"]) => sqlUsageScope(JSON.stringify([key, env]));

export function queryReviewTarget(conn: DbConn, schema: string | undefined): QueryReviewTarget {
  return { connId: conn.id, fingerprint: reviewFingerprint(connectionKey(conn), conn.env), source: dbSourceOf(conn), schema: schema ?? "" };
}

export function reviewTargetMatches(target: QueryReviewTarget, conn: DbConn | null, schema: string | undefined): boolean {
  return !!conn && target.connId === conn.id && target.fingerprint === reviewFingerprint(connectionKey(conn), conn.env) &&
    target.schema === (schema ?? "");
}

export const reviewTargetLabel = (target: QueryReviewTarget) => [target.source, target.schema || "登录账号默认 schema"].join(" · ");
export const reviewSqlMatches = (a: string, b: string) => a.trim().replace(/;\s*$/, "").trimEnd() === b.trim().replace(/;\s*$/, "").trimEnd();
export const queryTemplateLayoutKey = (id: string, connId: string | null, schema?: string) => `template:${JSON.stringify([id, connId, schema ?? ""])}`;
export const queryGridLayoutKey = (context: ResultExecutionContext, projection: string) =>
  `sql:${JSON.stringify([context.connId, reviewFingerprint(context.connectionKey, context.env), context.schema ?? "", projection])}`;

export function executedQuerySource(context: ResultExecutionContext, sql: string, parameterTypes?: QueryReviewSource["parameterTypes"]): QueryReviewSource {
  return { sql, connId: context.connId, schema: context.schema, source: context.source,
    fingerprint: context.connectionKey ? reviewFingerprint(context.connectionKey, context.env) : undefined, parameterTypes };
}
