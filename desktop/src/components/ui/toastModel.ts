import type { IconName } from "./icon";

export type ToastVariant = "success" | "error" | "warning" | "info";

/** 技术详情按需展开，复制错误时附上原文。 */
export interface ToastOptions {
  raw?: string;
  /** 一次性操作入口（如关闭标签后的「撤销」）；有它时通知停留更久，也不点空白即关。 */
  action?: { label: string; onClick: () => void };
  /** 归属标识：发起方之后可以用 `toast.dismiss(key)` 收回（如服务重启后「热替换失败」已过时）。 */
  key?: string;
  /** 同一轮事件的稳定身份；不同对象/重试轮次不得复用。key 同时可作为收回整组的标识。 */
  event?: { source: string; object: string; kind: string; round: string | number };
}

export interface ToastItem {
  id: number;
  message: string;
  variant: ToastVariant;
  raw?: string;
  action?: { label: string; onClick: () => void };
  key?: string;
  eventKey?: string;
  count?: number;
}

export interface ToastRecord extends ToastItem {
  status: "active" | "dismissed" | "resolved";
  count: number;
  createdAt: number;
}
export const toastEventKey = (options?: ToastOptions) => options?.event
  ? JSON.stringify([options.event.source, options.event.object, options.event.kind, options.event.round]) : options?.key;

export const TOAST_LIFETIME = 3500;
/** 同屏最多几条；批量失败时优先显示最新错误，其余折叠。 */
export const MAX_TOASTS = 4;
/** 保留总量上限：错误优先，但同样不能无限占用内存。与设计稿的最近 50 条一致。 */
const MAX_STORED_TOASTS = 50;
export function retainRecent<T extends ToastItem>(toasts: T[]): T[] {
  if (toasts.length <= MAX_STORED_TOASTS) return toasts;
  const recentErrors = toasts.filter((t) => t.variant === "error" && (!("status" in t) || t.status === "active")).slice(-MAX_STORED_TOASTS);
  const room = MAX_STORED_TOASTS - recentErrors.length;
  const ordinary = room > 0 ? toasts.filter((t) => !recentErrors.includes(t)).slice(-room) : [];
  return toasts.filter((t) => recentErrors.includes(t) || ordinary.includes(t));
}

export const variantIcons: Record<ToastVariant, IconName> = {
  success: "check",
  error: "alert",
  warning: "alertTriangle",
  info: "info",
};

export const variantIconBoxes: Record<ToastVariant, string> = {
  success: "bg-success/[0.14] text-success-ink",
  error: "bg-destructive/[0.14] text-destructive-ink",
  warning: "bg-warning/[0.14] text-warning-ink",
  info: "bg-accent text-primary",
};

export const variantProgress: Record<ToastVariant, string> = {
  success: "bg-success",
  error: "bg-destructive",
  warning: "bg-warning",
  info: "bg-primary",
};
