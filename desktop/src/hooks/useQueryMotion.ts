import { useEffect, useRef, useState } from "react";
import { useAppHidden } from "../lib/appVisibility";
import { useOperation, useOperationById, type Operation } from "../lib/operations";

export function useSqlQueryOperation(tabId?: string, executionId?: number) {
  const execution = useOperation(tabId ? `db.sql:${tabId}` : "");
  const explain = useOperation(tabId ? `db.explain:${tabId}` : "");
  const result = useOperationById(executionId);
  if (result) return result;
  if (execution?.endedAt === undefined && execution) return execution;
  if (explain?.endedAt === undefined && explain) return explain;
  return !execution ? explain : !explain || execution.id > explain.id ? execution : explain;
}

/** Only finish a wait the user actually saw; opening history must not replay it. */
export function useQueryMotion(operation: Operation | null, retained: boolean, active = true) {
  const hidden = useAppHidden();
  const observed = useRef<{ id: number; visible: boolean; retained: boolean }>();
  const [completion, setCompletion] = useState<{ id: number; reveal: boolean } | null>(null);
  useEffect(() => {
    if (!active || hidden) { observed.current = undefined; setCompletion(null); return; }
    if (!operation) { observed.current = undefined; return; }
    if (operation.endedAt === undefined) {
      if (observed.current?.id !== operation.id) {
        observed.current = { id: operation.id, visible: operation.visible, retained };
        setCompletion(null);
      } else if (operation.visible) observed.current.visible = true;
    } else {
      const previous = observed.current;
      observed.current = undefined;
      if (previous?.id === operation.id && previous.visible && operation.state === "success") {
        setCompletion({ id: operation.id, reveal: !previous.retained });
      }
    }
  }, [operation, retained, active, hidden]);
  useEffect(() => {
    if (!completion) return;
    const timer = window.setTimeout(() => setCompletion(null), 420);
    return () => window.clearTimeout(timer);
  }, [completion]);
  const settling = active && !hidden && completion?.id === operation?.id && completion !== null;
  return { settling, reveal: settling && !!completion?.reveal };
}
