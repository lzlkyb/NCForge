import { useEffect, useMemo, useState } from "react";
import type { ColumnInfo, ColumnMeta } from "../lib/dbApi";
import { resultTargetIssue, type ResultExecutionContext } from "../lib/dbResultContext";
import { columnsOf, connOf, rtOf, useConnOf, useConnRt } from "../lib/dbStore";
import { keyProjection, projectedColumnKeys, tableColumnKeys } from "../lib/resultColumnKeys";
import { sqlAssistScope } from "../lib/sqlAssistLearning";
import { readSqlBusinessMetadata, type SqlBusinessMetadata } from "../lib/sqlBusiness";

export function useResultColumnKeys({ context, columns, table, fields, enabled }: {
  context?: ResultExecutionContext;
  columns: ColumnMeta[];
  table?: string;
  fields?: ColumnInfo[] | null;
  enabled: boolean;
}) {
  const connId = context?.connId;
  const connection = useConnOf(connId);
  const runtime = useConnRt(connId);
  const liveSchema = runtime.currentSchema ?? runtime.info?.schema;
  const projection = useMemo(() => !table && context ? keyProjection(context.sql, context.schema) : null, [context, table]);
  const qualifiedTable = table && (context?.schema && !table.includes(".") ? `${context.schema}.${table}` : table).toUpperCase();
  const tables = useMemo(() => qualifiedTable ? [qualifiedTable] : [...new Set(projection?.sources.map(source => source.table).filter(Boolean))], [qualifiedTable, projection]);
  const [loaded, setLoaded] = useState<{ context: ResultExecutionContext; tables: string[];
    catalog: Map<string, ColumnInfo[]>; business?: SqlBusinessMetadata | null } | null>(null);
  const trusted = !!context && !!connection && context.schema === liveSchema && !resultTargetIssue(context, connection, liveSchema);
  const ready = enabled && trusted && runtime.status === "connected";

  useEffect(() => {
    if (!ready || !connId || !context || !tables.length) return;
    let live = true;
    const current = () => {
      const runtime = rtOf(connId);
      const schema = runtime.currentSchema ?? runtime.info?.schema;
      return live && runtime.status === "connected" && context.schema === schema
        && !resultTargetIssue(context, connOf(connId), schema);
    };
    const catalog = qualifiedTable ? Promise.resolve(new Map<string, ColumnInfo[]>())
      : Promise.all(tables.map(async name => [name, await columnsOf(connId, name).catch(() => [])] as const)).then(entries => new Map(entries));
    void catalog.then(async catalog => {
      if (!current()) return;
      setLoaded({ context, tables, catalog });
      // NC relations are scoped to the current schema. Reuse the isolated lookup and its cache.
      if (tables.length !== 1) return;
      const [owner, name] = tables[0].split(".");
      if (name && owner !== liveSchema?.toUpperCase()) return;
      const scope = sqlAssistScope(connId);
      if (!scope) return;
      const business = await readSqlBusinessMetadata(connId, scope, name ?? owner, current).catch(() => null);
      if (business && current()) setLoaded({ context, tables, catalog, business });
    });
    return () => { live = false; };
  }, [context, connId, ready, tables, qualifiedTable, liveSchema]);

  return useMemo(() => {
    const current = loaded?.context === context && loaded?.tables === tables ? loaded : null;
    if (qualifiedTable) return tableColumnKeys(columns, qualifiedTable, fields, current?.business);
    return current && projection ? projectedColumnKeys(projection, columns, current.catalog, current.business) : [];
  }, [columns, context, fields, loaded, projection, qualifiedTable, tables]);
}
