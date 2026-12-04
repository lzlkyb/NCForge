import { useSyncExternalStore } from "react";
import { transferRowsSession, type TransferOptions } from "../lib/transferRowsSession";
import { planBlocker } from "../lib/transferPlan";
export type { TransferForm, TransferRun } from "../lib/transferRowsSession";

/** 弹窗只是会话的视图；关闭后保留同一轮搬运的表单、批次回执与停止入口。 */
export function useTransferRows(opts: TransferOptions) {
  const session = transferRowsSession(opts);
  const { form, run } = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  return { form, run, ready: session.ready(), blocker: planBlocker(form.plan), sameTarget: session.sameTarget(),
    patch: session.patch, pick: session.pick, loadPlan: session.loadPlan, start: session.start, stop: session.stop };
}
