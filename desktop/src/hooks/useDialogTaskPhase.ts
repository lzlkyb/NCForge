import { useCallback, useEffect, useRef, useState } from "react";

type Phase = "idle" | "read" | "write";
/** 只读等待可退出并丢弃晚回复；进入实际写入后保留窗口，直到收到写入回执。 */
export function useDialogTaskPhase(scope: unknown) {
  const [phase, setPhase] = useState<Phase>("idle");
  const state = useRef({ phase: "idle" as Phase, seq: 0 });
  const invalidate = useCallback(() => { state.current = { phase: "idle", seq: state.current.seq + 1 }; setPhase("idle"); }, []);
  useEffect(() => { invalidate(); return () => { state.current = { phase: "idle", seq: state.current.seq + 1 }; }; }, [scope, invalidate]);
  const current = useCallback((ticket: number) => ticket === state.current.seq && state.current.phase !== "idle", []);
  const begin = useCallback((next: Exclude<Phase, "idle">) => {
    if (state.current.phase !== "idle") return null;
    state.current = { phase: next, seq: state.current.seq + 1 }; setPhase(next); return state.current.seq;
  }, []);
  const finish = useCallback((ticket: number) => { if (current(ticket)) invalidate(); }, [current, invalidate]);
  const write = useCallback((ticket: number) => { if (!current(ticket)) return false; state.current.phase = "write"; setPhase("write"); return true; }, [current]);
  const close = useCallback((onClose: () => void) => { if (state.current.phase === "write") return; invalidate(); onClose(); }, [invalidate]);
  return { busy: phase !== "idle", writing: phase === "write", begin, current, finish, write, close };
}
