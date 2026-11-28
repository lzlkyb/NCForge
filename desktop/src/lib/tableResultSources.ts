import { executedQuerySource } from "./dbQueryReview";
import type { ResultSnapshot } from "./dbResultTools";
import type { TransferSource } from "./resultTransferContext";
import { reviewTableSql } from "./sqlQueryParameters";
import type { TablePage } from "./tablePaging";

export function tableResultSources(page: TablePage, tabId: string, table: string, keys: string[], timeoutSec: number) {
  const { context, pageNumber, at, columns, rows } = page;
  const { source, schema, connectionKey, connId } = context;
  const complete = pageNumber === 1 && !page.hasNext;
  const snapshot: ResultSnapshot = { source: `${source} · ${table} · 第 ${pageNumber} 页`, schema, originTabId: tabId, sql: page.sql, at, complete, columns, rows };
  const transferSource: TransferSource = { connId, resultId: `${tabId}:${at}`, tabId, sql: page.exportSql, params: page.params, source, schema, connectionKey, complete, table, keys, timeoutSec };
  const named = reviewTableSql(page.exportSql, page.params);
  const review = named ? executedQuerySource(context, named.sql, named.parameterTypes) : undefined;
  return { snapshot, transferSource, review };
}
