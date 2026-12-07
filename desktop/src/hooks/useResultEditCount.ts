import { useEffect, useState } from "react";
import { reportEditCount } from "../lib/dbDirtyEdits";

/** Keep un-applied editor text under the same result close/requery guard as row drafts. */
export function useResultEditCount(owner: string, drafts: number, saving: boolean, reviewing: boolean, closeReview: () => void) {
  const [pendingInput, onPendingChange] = useState(false);
  const dirtyCount = drafts + Number(pendingInput);
  useEffect(() => {
    reportEditCount(owner, dirtyCount);
    if (!dirtyCount && !saving && reviewing) closeReview();
  }, [owner, dirtyCount, saving, reviewing, closeReview]);
  useEffect(() => () => reportEditCount(owner, 0), [owner]);
  return { dirtyCount, onPendingChange };
}
