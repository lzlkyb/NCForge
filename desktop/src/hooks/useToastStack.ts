import { useCallback, useState } from "react";
import { retainRecent, toastEventKey, type ToastOptions, type ToastRecord, type ToastVariant } from "../components/ui/toastModel";

let nextId = 0;
type DismissedEvent = { group?: string; variant: ToastVariant };
interface Stack { records: ToastRecord[]; overflow: number; dismissed: Map<string, DismissedEvent>; }
// 展示历史可以清除，近期关闭意图不能随之清除；会话内只记最近 500 个事件，避免无限增长。
const remember = (map: Map<string, DismissedEvent>, record: ToastRecord) => {
  if (!record.eventKey) return;
  map.delete(record.eventKey); map.set(record.eventKey, { group: record.key, variant: record.variant });
  if (map.size > 500) map.delete(map.keys().next().value!);
};
export function useToastStack() {
  const [{ records, overflow }, setStack] = useState<Stack>({ records: [], overflow: 0, dismissed: new Map() });
  const addToast = useCallback((message: string, variant: ToastVariant = "info", options?: ToastOptions) => {
    const id = ++nextId, createdAt = Date.now(), key = toastEventKey(options);
    setStack(prev => {
      const old = key ? [...prev.records].reverse().find(t => (t.eventKey ?? t.key) === key && t.status !== "resolved") : undefined;
      const closed = key ? prev.dismissed.get(key) : undefined;
      const hidden = old ? old.status === "dismissed" : !!closed;
      // 相同事件只更新一次浮层；用户已关闭的轮次不因轮询或换文案复活。
      // 显式 dismiss(key) 表示旧原因结束，之后同 key 可开始下一轮。
      // An error upgrade must remount even if the previous warning is already exiting.
      const upgraded = old && old.variant !== "error" && variant === "error";
      const record: ToastRecord = { id: upgraded ? id : old?.id ?? id, createdAt: old?.createdAt ?? createdAt, message, variant,
        key: options?.key ?? key, eventKey: key, raw: options?.raw, action: options?.action, count: (old?.count ?? 0) + 1,
        status: hidden && !((old?.variant ?? closed?.variant) !== "error" && variant === "error") ? "dismissed" : "active" };
      const next = old ? prev.records.map(t => t.id === old.id ? record : t) : [...prev.records, record];
      const retained = retainRecent(next);
      return { ...prev, records: retained, overflow: record.status === "active" ? prev.overflow + next.length - retained.length : prev.overflow };
    });
  }, []);
  const dismiss = useCallback((id: number) => setStack(prev => {
    const dismissed = new Map(prev.dismissed), old = prev.records.find(t=>t.id===id);
    if (old?.status === "active") remember(dismissed, old);
    const records = prev.records.map(t => t.id === id && t.status === "active" ? { ...t, status: "dismissed" as const, action: undefined } : t);
    return { records, dismissed, overflow: records.some(t => t.status === "active") ? prev.overflow : 0 };
  }), []);
  const dismissByKey = useCallback((key: string, resolved = true) => setStack(prev => {
    const dismissed = new Map(prev.dismissed);
    if (resolved) { for (const [event, value] of dismissed) if (value.group === key) dismissed.delete(event); }
    else for (const record of prev.records) if (record.key===key && record.status!=="resolved") remember(dismissed, record);
    const records = prev.records.map(t => t.key === key && t.status !== "resolved" ? { ...t, status: resolved ? "resolved" as const : "dismissed" as const, action: undefined } : t);
    return { records, dismissed, overflow: records.some(t => t.status === "active") ? prev.overflow : 0 };
  }), []);
  const dismissAll = useCallback(() => setStack(prev => {
    const dismissed = new Map(prev.dismissed);
    for (const record of prev.records) if (record.status==="active") remember(dismissed,record);
    return { dismissed, records: prev.records.map(t => t.status === "active" ? { ...t, status: "dismissed", action: undefined } : t), overflow: 0 };
  }), []);
  const clearOverflow = useCallback(() => setStack(prev => ({ ...prev, overflow: 0 })), []);
  const clearHistory = useCallback(() => setStack(prev => ({ ...prev, records: prev.records.filter(t => t.status === "active"), overflow: 0 })), []);
  return { records, overflow, addToast, dismiss, dismissByKey, dismissAll, clearOverflow, clearHistory };
}
