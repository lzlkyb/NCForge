import { useSyncExternalStore } from "react";
import { dbApi } from "../lib/dbApi";
import { friendlyDbError } from "../lib/db";
import { connOf, rtOf } from "../lib/dbStore";
import { connectionKey } from "../lib/dbResultContext";
import { dbTaskSpec } from "../lib/dbOperations";
import { beginOperation } from "../lib/operations";
import { workspaceEpoch } from "../lib/workspaceEpoch";
import type { StructDiff } from "../lib/dbStructDiff";

interface Options { connId: string; table: string; leftOwner: string; tabId?: string; }
interface Snapshot {
  rightConn: string; owner: string; other: string;
  busy: boolean; err: string | null; res: StructDiff | null;
}
function createSession(opts: Options, key: string) {
  let state: Snapshot = { rightConn: opts.connId, owner: "", other: opts.table, busy: false, err: null, res: null };
  let resultTarget: string | null = null;
  const endpoints = () => JSON.stringify([workspaceEpoch(), connectionKey(connOf(opts.connId)), connectionKey(connOf(state.rightConn))]);
  const snapshot = () => {
    // Retained DDL belongs to the addresses/accounts that produced it, not just IDs.
    if (state.res && resultTarget !== endpoints()) {
      resultTarget = null;
      state = { ...state, res: null, err: "连接目标已变化，请重新对比表结构" };
    }
    return state;
  };
  const listeners = new Set<() => void>();
  const patch = (value: Partial<Snapshot>) => { state = { ...state, ...value }; listeners.forEach(fn => fn()); };
  return {
    snapshot,
    retained: () => state.busy || listeners.size > 0,
    subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    patch: (value: Pick<Partial<Snapshot>, "owner" | "other">) => { if (!state.busy) patch({ ...value, res: null, err: null }); },
    pick: (rightConn: string) => {
      if (state.busy) return;
      const rt = rtOf(rightConn);
      patch({ rightConn, owner: (rt.currentSchema ?? rt.info?.schema ?? "").toUpperCase(), res: null, err: null });
    },
    run: async () => {
      if (state.busy || !opts.leftOwner || !state.owner.trim() || !state.other.trim()) return;
      const task = beginOperation(dbTaskSpec("struct-diff:" + key, "对比表结构", opts.connId, opts.leftOwner + "." + opts.table, undefined, opts.tabId));
      if (!task) return;
      const target = { id: state.rightConn, owner: state.owner.trim(), table: state.other.trim() };
      const identity = endpoints();
      patch({ busy: true, err: null, res: null });
      try {
        const res = await dbApi.structDiff({ id: opts.connId, owner: opts.leftOwner, table: opts.table }, target);
        if (identity !== endpoints()) {
          patch({ err: "连接目标已变化，请重新对比表结构" });
          task.finish("cancelled", "连接目标已变化，旧对比结果未展示，请重新对比");
          return;
        }
        resultTarget = identity;
        patch({ res });
        task.finish("success", res.ddl.length === 0 ? "结构一致" : "发现 " + res.ddl.length + " 处需要调整（未执行任何 DDL）");
      } catch (e) {
        patch({ err: friendlyDbError(e) });
        task.finish("failed", "结构对比失败，从来源表的「更多表操作 → 与另一张表对比结构」重开查看原因");
      } finally { patch({ busy: false }); }
    },
  };
}
const sessions = new Map<string, ReturnType<typeof createSession>>();
export function useStructDiff(opts: Options) {
  // 状态归属查询会话，而非弹窗；离开、重开不会丢失回执或把旧结果写进另一个 schema。
  const key = JSON.stringify([workspaceEpoch(), opts.connId, opts.leftOwner, opts.table, opts.tabId, connectionKey(connOf(opts.connId))]);
  let session = sessions.get(key);
  if (!session) {
    for (const [id, previous] of sessions) {
      if (sessions.size < 20) break;
      if (!previous.retained()) sessions.delete(id);
    }
    session = createSession(opts, key); sessions.set(key, session);
  }
  const snapshot = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  return { ...snapshot, patch: session.patch, pick: session.pick, run: session.run };
}
