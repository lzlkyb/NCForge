import { DbQueryStatus } from "./DbQueryFeedback";
import { useSqlQueryOperation } from "../../hooks/useQueryMotion";
export { QueryElapsed } from "./DbQueryFeedback";

/** Compatibility entry point for execution feedback in existing result headers. */
export function SqlExecutionFeedback({ tabId, executionId, previousAt }: { tabId?: string; executionId?: number; previousAt?: number }) {
  const operation = useSqlQueryOperation(tabId, executionId);
  return <DbQueryStatus operation={operation} previousAt={previousAt} />;
}
