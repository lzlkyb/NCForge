import { friendlyDbError } from "./db";
import { dbApi } from "./dbApi";
import { rtOf, connOf } from "./dbStore";
import { ask, confirmProdWrite } from "./dbConfirm";
import { beginOperation, cancelOperation, type OperationHandle } from "./operations";
import { dbTaskSpec } from "./dbOperations";
import { listen } from "./tauri";
import { planBlocker, type TransferPlan, type TransferRowsOut } from "./transferPlan";
import { connectionKey } from "./dbResultContext";
import { workspaceEpoch } from "./workspaceEpoch";

export interface TransferForm {
  rightConn: string; owner: string; other: string; mode: "append" | "replace";
  filter: string; plan: TransferPlan | null;
}
export interface TransferRun {
  busy: { rows: number; canceling: boolean; progressKnown: boolean } | null;
  preparing: boolean; planning: boolean;
  out: TransferRowsOut | null; err: string | null;
}
export interface TransferOptions { connId: string; table: string; tabId?: string; leftOwner: string; }
let seq = 0;
function createSession(opts: TransferOptions, scope: string) {
  const epoch = workspaceEpoch();
  let state = {
    form: { rightConn: opts.connId, owner: "", other: "", mode: "append", filter: "", plan: null } as TransferForm,
    run: { busy: null, preparing: false, planning: false, out: null, err: null } as TransferRun,
  };
  let planRequest = 0, preparationRequest = 0;
  let planTarget: string | null = null;
  const endpoints = () => JSON.stringify([workspaceEpoch(), connectionKey(connOf(opts.connId)), connectionKey(connOf(state.form.rightConn))]);
  const snapshot = () => {
    // A stable connection ID can point to a different database after settings change.
    if (state.form.plan && planTarget !== endpoints()) {
      planRequest++; planTarget = null;
      state = { ...state, form: { ...state.form, plan: null },
        run: { ...state.run, planning: false, err: "连接目标已变化，请重新读取列映射并核对目标" } };
    }
    return state;
  };
  let task: OperationHandle | null = null;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach(fn => fn());
  const patchRun = (value: Partial<TransferRun>) => { state = { ...state, run: { ...state.run, ...value } }; notify(); };
  const patchForm = (value: Partial<TransferForm>) => { state = { ...state, form: { ...state.form, ...value } }; notify(); };
  const locked = () => !!state.run.busy || state.run.preparing;
  const sameTarget = () => state.form.rightConn === opts.connId
    && state.form.owner.trim().toUpperCase() === opts.leftOwner.trim().toUpperCase()
    && state.form.other.trim().toUpperCase() === opts.table.trim().toUpperCase();
  const ready = () => !!snapshot().form.plan && !!opts.leftOwner && !!state.form.owner.trim() && !!state.form.other.trim()
    && !locked() && !planBlocker(state.form.plan) && !sameTarget();
  const patch = (value: Partial<TransferForm>) => {
    if (locked()) return;
    planRequest++;
    const targetChanged = ["rightConn", "owner", "other"].some(k => k in value);
    patchForm({ ...value, ...(targetChanged ? { plan: null } : {}) });
    patchRun({ err: null, out: null, planning: false });
  };
  const loadPlan = async () => {
    if (locked()) return;
    const request = ++planRequest, form = state.form, target = endpoints();
    patchForm({ plan: null }); patchRun({ err: null, out: null, planning: true });
    try {
      const plan = await dbApi.transferPlan(
        { id: opts.connId, owner: opts.leftOwner, table: opts.table },
        { id: form.rightConn, owner: form.owner.trim(), table: form.other.trim() },
      );
      if (request === planRequest) {
        if (target === endpoints()) { planTarget = target; patchForm({ plan }); }
        else patchRun({ err: "连接目标已变化，请重新读取列映射并核对目标" });
      }
    } catch (e) { if (request === planRequest) patchRun({ err: friendlyDbError(e) }); }
    finally { if (request === planRequest) patchRun({ planning: false }); }
  };
  const start = async () => {
    if (!ready()) return;
    // 在任何确认对话框之前上锁，避免连点弹出两份确认后重复提交；确认和写入始终使用同一快照。
    const form = state.form, target = form.owner.trim() + "." + form.other.trim();
    const attempt = ++preparationRequest;
    const current = () => attempt === preparationRequest;
    const endpoints = [connectionKey(connOf(opts.connId)), connectionKey(connOf(form.rightConn))];
    const targetUnchanged = () => workspaceEpoch() === epoch
      && connectionKey(connOf(opts.connId)) === endpoints[0] && connectionKey(connOf(form.rightConn)) === endpoints[1];
    patchRun({ preparing: true, out: null, err: null });
    let unlisten: (() => void) | undefined, handle: OperationHandle | null = null;
    try {
      if (form.mode === "replace" && !await ask("清空 " + target + " 后搬运？",
        "目标表 " + target + " 的现有数据会被 DELETE 掉，并随第一批一起提交、无法回滚。\n确认目标表选对了再继续（当前目标连接：" + (connOf(form.rightConn)?.name ?? form.rightConn) + "）。", "清空并搬运", true)) return;
      if (!current()) return;
      const head = "-- " + (form.mode === "replace" ? "清空 " : "向 ") + target + " 并写入 " + opts.table + " 的数据";
      if (!await confirmProdWrite(opts.tabId ?? opts.connId, form.rightConn, head) || !current()) return;
      if (!targetUnchanged()) throw new Error("工程或连接目标已变化，尚未开始搬运；请重新确认目标");
      const id = ++seq;
      let progressKnown = true;
      // 后端 commit 后才发本批行数；失败批未提交，不能累计。监听属于任务，不随弹窗卸载。
      unlisten = await listen<{ rows: number; transferId?: number; failed?: boolean }>("db:transfer-progress", p => {
        if (p.transferId !== id || p.failed || !state.run.busy || task !== handle) return;
        const rows = state.run.busy.rows + p.rows;
        patchRun({ busy: { ...state.run.busy, rows } });
        handle?.update?.({ progress: { done: rows, unit: "行提交回执" } });
      }).catch(() => { progressKnown = false; return undefined; });
      if (!current()) return;
      if (!targetUnchanged()) throw new Error("工程或连接目标已变化，尚未开始搬运；请重新确认目标");
      handle = beginOperation({
        ...dbTaskSpec("move:" + scope + ":" + JSON.stringify([form.rightConn, form.owner.trim(), form.other.trim()]), "搬运表数据", opts.connId, opts.leftOwner + "." + opts.table + " → " + (connOf(form.rightConn)?.name ?? form.rightConn) + " · " + target, undefined, opts.tabId),
        cancel: async () => {
          if (!state.run.busy) return;
          patchRun({ busy: { ...state.run.busy, canceling: true } });
          try {
            if (!await dbApi.cancelTransferRows(id)) throw new Error("这次搬运尚未登记或已经结束，无法发送停止请求；请核对搬运结果。");
          } catch (e) {
            patchRun({ err: "停止失败：" + friendlyDbError(e) + "。搬运仍在继续，可重试停止。",
              busy: state.run.busy ? { ...state.run.busy, canceling: false } : null });
            throw e;
          }
        },
      });
      if (!handle) return;
      task = handle;
      patchRun({ busy: { rows: 0, canceling: false, progressKnown }, preparing: false });
      if (!progressKnown) handle.update?.({ detail: "实时进度不可用，等待最终回执；可请求停止" });
      const res = await dbApi.transferRows({
        from: { id: opts.connId, owner: opts.leftOwner, table: opts.table },
        to: { id: form.rightConn, owner: form.owner.trim(), table: form.other.trim() },
        filter: form.filter.trim() || null, mode: form.mode, transferId: id,
      });
      patchRun({ out: res, err: null });
      const changed = res.copied > 0 || res.cleared;
      handle.finish(res.canceled ? changed ? "partial" : "cancelled" : "success",
        (res.canceled ? "已停止，剩余数据未继续搬运；" : "") + "已提交 " + res.copied + " 行，" + res.batches + " 批" + (res.cleared ? "；目标表已清空" : "") + (res.canceled && changed ? "，已提交内容不会回滚" : ""));
    } catch (e) {
      if (!current()) return;
      const busy = state.run.busy;
      const receipt = busy?.progressKnown ? "已收到 " + busy.rows + " 行提交回执" : "已提交行数未知（实时进度不可用）";
      patchRun({ err: handle ? friendlyDbError(e) + "。" + receipt + "；当前批结果请核对目标表，已提交的批次不会回滚。" : friendlyDbError(e) });
      handle?.finish(!busy?.progressKnown || busy.rows > 0 ? "partial" : "failed", "搬运中断；" + receipt + "；当前批可能未确认，请核对目标表，已提交内容不会回滚");
    } finally {
      unlisten?.();
      if (task === handle) task = null;
      if (current()) patchRun({ busy: null, preparing: false });
    }
  };
  return {
    snapshot,
    subscribe: (fn: () => void) => { listeners.add(fn); return () => {
      listeners.delete(fn);
      // 确认阶段离开视图等同放弃这次准备；实际写入开始后只离开视图，继续保留批次回执。
      if (!listeners.size && state.run.preparing) { preparationRequest++; patchRun({ preparing: false }); }
    }; },
    active: () => locked() || listeners.size > 0, ready, sameTarget, patch, loadPlan, start,
    pick: (rightConn: string) => { const rt = rtOf(rightConn); patch({ rightConn, owner: (rt.currentSchema ?? rt.info?.schema ?? "").toUpperCase() }); },
    stop: () => { if (task) void cancelOperation(task.id); },
  };
}
const sessions = new Map<string, ReturnType<typeof createSession>>();
export function transferRowsSession(opts: TransferOptions) {
  const key = JSON.stringify([workspaceEpoch(), opts.connId, opts.leftOwner, opts.table, opts.tabId, connectionKey(connOf(opts.connId))]);
  let session = sessions.get(key);
  if (!session) {
    for (const [id, previous] of sessions) {
      if (sessions.size < 20) break;
      if (!previous.active() && !previous.snapshot().run.planning) sessions.delete(id);
    }
    session = createSession(opts, key); sessions.set(key, session);
  }
  return session;
}
