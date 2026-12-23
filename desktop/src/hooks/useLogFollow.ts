import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAppHidden } from "../lib/appVisibility";
import { failureText } from "../lib/friendlyError";
import { followLogs, mergeFollowEntries, type FollowResult, type QueryArgs } from "../lib/ncLog";

const POLL_MS = 3800;

interface Snapshot extends FollowResult {
  homeChangedAt: number;
}

export function useLogFollow(args: QueryArgs, active: boolean) {
  const [mode, setMode] = useState<"off" | "running" | "suspended">("off");
  const appHidden = useAppHidden();
  const eligible = active && !appHidden;
  const running = eligible && mode === "running";
  const queryClient = useQueryClient();
  const id = useId();
  const key = useMemo(() => ["nc-log-follow", id, args], [id, args]);
  const inFlight = useRef<Promise<FollowResult>>();
  const start = useCallback(() => setMode("running"), []);

  const poll = useQuery<Snapshot>({
    queryKey: key,
    queryFn: async ({ signal }) => {
      // A dispatched Tauri read cannot be aborted. Wait for it to settle before a new scope reads.
      await inFlight.current?.catch(() => undefined);
      signal.throwIfAborted();
      const previous = queryClient.getQueryData<Snapshot>(key);
      const request = followLogs({ query: args, cursor: previous?.cursor ?? null });
      inFlight.current = request;
      try {
        const batch = await request;
        signal.throwIfAborted();
        const history = batch.changedHome ? undefined : previous;
        if (batch.changedHome) {
          void queryClient.invalidateQueries({ queryKey: ["nc-log"] });
          void queryClient.invalidateQueries({ queryKey: ["nc-log-sources"] });
        }
        return {
          ...batch,
          entries: batch.entries.length
            ? mergeFollowEntries(batch.entries, history?.entries ?? [], args.limit ?? 300)
            : history?.entries ?? [],
          rotated: batch.rotated || (history?.rotated ?? false),
          clipped: batch.clipped || (history?.clipped ?? false),
          homeChangedAt: batch.changedHome ? Date.now() : history?.homeChangedAt ?? 0,
        };
      } finally {
        if (inFlight.current === request) inFlight.current = undefined;
      }
    },
    enabled: running,
    refetchInterval: running ? POLL_MS : false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
    gcTime: 0,
  });

  useLayoutEffect(() => {
    if (!eligible) setMode((current) => current === "running" ? "suspended" : current);
  }, [eligible]);

  useLayoutEffect(() => {
    if (!running) return;
    return () => { void queryClient.cancelQueries({ queryKey: key, exact: true }); };
  }, [running, key, queryClient]);

  return {
    snapshot: poll.data,
    updatedAt: poll.dataUpdatedAt,
    running,
    paused: mode === "suspended",
    error: running && poll.isError ? failureText("跟随读取日志", poll.error) : null,
    start,
    toggle: () => setMode((current) => current === "running" ? "off" : "running"),
  };
}
