import { useCallback, useState } from "react";
import { DbQueryStatus } from "../components/db/DbQueryFeedback";
import { DbQueryTrack, DbQueryWaiting } from "../components/db/DbQueryMotion";
import { dbApi } from "../lib/dbApi";
import { friendlyDbError, parseDbError } from "../lib/db";
import { dbCancelled, dbTaskSpec } from "../lib/dbOperations";
import { connOf, ownsCursor } from "../lib/dbStore";
import { beginOperation, useOperationById, type OperationHandle } from "../lib/operations";
import { useQueryMotion } from "./useQueryMotion";
let nextRead = 0;

export function finishTableReadFailure(task: OperationHandle | null, error: unknown) {
  const cancelled = dbCancelled(error);
  task?.finish(cancelled ? "cancelled" : "failed", cancelled ? "数据库已确认停止" : "查询失败，返回数据库页查看详细错误");
  if (cancelled) return null;
  const parsed = parseDbError(error);
  const connectionError = parsed.code === "session-lost" || parsed.code === "probe-failed" ? parsed : null;
  return { connectionError, readError: connectionError ? null : friendlyDbError(error) };
}

/** Keep operation subscription and presentation separate from the editable table. */
export function useTableQueryFeedback(tabId: string, connId: string, source: string, active: boolean, previousAt?: number) {
  const [query, setQuery] = useState<{ id?: number; sql?: string }>({});
  const [readError, setReadError] = useState<string | null>(null);
  const operation = useOperationById(query.id);
  const motion = useQueryMotion(operation, previousAt !== undefined, active);
  const beginRead = useCallback((generation: number, page: number, current: () => boolean) => {
    // A tab can remount while an older read is still awaiting its driver reply.
    const cursorOwner = `table:${tabId}:${generation}:${++nextRead}`;
    const task = beginOperation({
      ...dbTaskSpec(cursorOwner, "查询表数据", connId, `${source} · 第 ${page} 页`, connOf(connId)?.name, tabId),
      phase: "等待数据库返回", cancelled: dbCancelled,
      cancel: async () => {
        if (!current() || !ownsCursor(connId, null, cursorOwner)) throw new Error("查询已结束或会话已切换");
        await dbApi.cancel(connId, null);
      },
    });
    setQuery({ id: task?.id }); setReadError(null);
    return task ? { ...task, cursorOwner } : null;
  }, [tabId, connId, source]);
  const setQuerySql = useCallback((sql: string) => setQuery(value => ({ ...value, sql })), []);
  return { beginRead, setQuerySql, readError, setReadError, reveal: motion.reveal,
    chrome: <><DbQueryStatus operation={operation} previousAt={previousAt} sql={query.sql} settling={motion.settling} stop /><DbQueryTrack operation={operation} settling={motion.settling} enabled={previousAt !== undefined} /></>,
    waiting: <DbQueryWaiting operation={operation} source={source} sql={query.sql} />,
  };
}
