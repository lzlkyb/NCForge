import { useState, useCallback, useEffect, useRef, createContext, useContext, type ReactNode } from "react";
import { Icon } from "./icon";
import { usePresence } from "../../hooks/usePresence";
import { useAutoAnimateRM } from "../../hooks/useAutoAnimateRM";
import { useAppHidden } from "../../lib/appVisibility";
import { copyText } from "../../lib/utils";
import {
  MAX_TOASTS,
  TOAST_LIFETIME,
  retainRecent,
  variantIconBoxes,
  variantIcons,
  variantProgress,
  type ToastItem,
  type ToastOptions,
  type ToastVariant,
} from "./toastModel";


interface ToastContextValue {
  toast: (message: string, variant?: ToastVariant, options?: ToastOptions) => void;
}

const ToastContext = createContext<ToastContextValue>({ toast: () => {} });

/**
 * Toast 文案规范（UI 精修统一约定，调用方请遵守）：
 *  - success：操作成功类（"已复制" / "已还原到操作前版本"），用 check 图标
 *  - error：  失败/异常类（"复制失败：…" / 接口报错），用 alertTriangle 图标
 *  - warning：需提醒但非阻断（保留）
 *  - info：   中性提示（保留）
 * 约定：文案简洁、动宾结构；成功态不重复写"成功"二字（图标已表达）。
 */
export function useToast() {
  return useContext(ToastContext);
}

// 模块级单例：供非组件代码（如 lib/tauri.ts 的 invokeOrToast）直接调用 toast。
// 由 ToastProvider 挂载时写入实现；未挂载时调用为 no-op。
type ToastFn = {
  (message: string, variant?: ToastVariant, options?: ToastOptions): void;
  error: (message: string, options?: ToastOptions) => void;
  success: (message: string, options?: ToastOptions) => void;
  warning: (message: string, options?: ToastOptions) => void;
  info: (message: string, options?: ToastOptions) => void;
  /** 收回带该 key 的通知（没有就什么都不做）。错误通知不自动消失，内容过时时由发起方收回。 */
  dismiss: (key: string) => void;
};

let toastImpl: ((message: string, variant?: ToastVariant, options?: ToastOptions) => void) | null = null;
let dismissImpl: ((key: string) => void) | null = null;

function emitToast(message: string, variant: ToastVariant = "info", options?: ToastOptions) {
  toastImpl?.(message, variant, options);
}

/**
 * 统一出口。保留 `toast(message, variant)` 老调用方式（options 可选、向后兼容），
 * 另提供 `toast.error(中文文案, { raw: String(e) })` 便捷方法，把可搜索的英文原文
 * 一并带进 toast——「复制全部错误」时会附在中文文案之后。
 */
export const toast: ToastFn = Object.assign(emitToast, {
  error: (m: string, o?: ToastOptions) => emitToast(m, "error", o),
  success: (m: string, o?: ToastOptions) => emitToast(m, "success", o),
  warning: (m: string, o?: ToastOptions) => emitToast(m, "warning", o),
  info: (m: string, o?: ToastOptions) => emitToast(m, "info", o),
  dismiss: (key: string) => dismissImpl?.(key),
}) as ToastFn;

let toastId = 0;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [{ toasts, overflow }, setStack] = useState<{ toasts: ToastItem[]; overflow: number }>({ toasts: [], overflow: 0 });
  const [showErrors, setShowErrors] = useState(false);
  const [copyReceipt, setCopyReceipt] = useState<{ ids: string; ok: boolean } | null>(null);
  const stackRef = useAutoAnimateRM<HTMLDivElement>();

  const addToast = useCallback((message: string, variant: ToastVariant = "info", options?: ToastOptions) => {
    const id = ++toastId;
    // 只有调用方给出稳定事件 key 才合并；无 key 的相同文案可能是不同事件。
    const sameEvent = (t: ToastItem) => !!options?.key && t.key === options.key && t.message === message && t.variant === variant;
    setStack(prev => {
      const rest = prev.toasts.filter((t) => !sameEvent(t));
      const next = [...rest, { id, message, variant, raw: options?.raw, action: options?.action, key: options?.key }];
      const retained = retainRecent(next);
      return { toasts: retained, overflow: prev.overflow + next.length - retained.length };
    });
  }, []);

  const removeToast = useCallback((id: number) => {
    setStack(prev => ({ ...prev, toasts: prev.toasts.filter((t) => t.id !== id) }));
  }, []);

  const dismissByKey = useCallback((key: string) => {
    setStack(prev => prev.toasts.some((t) => t.key === key)
      ? { ...prev, toasts: prev.toasts.filter((t) => t.key !== key) } : prev);
  }, []);

  // 批量失败时用户最想要的是「把这一串贴给同事/日志」，逐条复制不现实。
  const errors = toasts.filter((t) => t.variant === "error");
  // 默认视图最多 MAX_TOASTS 张卡，错误优先占位；全部保留错误可在「查看错误」里翻。
  // 超出保留总量的通知和折叠错误都在此处明示，不能静默丢失。
  const ordinary = toasts.filter((t) => t.variant !== "error").slice(-MAX_TOASTS);
  const recentErrors = errors.slice(-MAX_TOASTS);
  // 注意 `slice(-0)` 等于 `slice(0)`（整段），名额为 0 时必须显式给空数组
  const room = MAX_TOASTS - recentErrors.length;
  const fill = room > 0 ? ordinary.slice(-room) : [];
  if (showErrors && errors.length <= MAX_TOASTS) setShowErrors(false);
  const expandedErrors = showErrors && errors.length > MAX_TOASTS;
  const visibleToasts = expandedErrors
    ? errors
    : toasts.filter((t) => recentErrors.includes(t) || fill.includes(t));
  // 错误占满四个展示位时，单独发一条成功通知会被遮住；回执留在复制入口旁。
  const ids = errors.map(error => error.id).join(",");
  const copyAllErrors = () => {
    const text = errors.map((t) => t.raw ? `${t.message}\n--- raw ---\n${t.raw}` : t.message).join("\n");
    void copyText(text,
      () => setCopyReceipt({ ids, ok: true }),
      () => setCopyReceipt({ ids, ok: false }),
    );
  };
  const receipt = copyReceipt?.ids === ids ? copyReceipt : null;
  const copyControl = <>
    <button type="button" className="ui-toast-tool" onClick={copyAllErrors}>
      <Icon name={receipt?.ok ? "check" : "copy"} size={16} aria-hidden="true" />
      {errors.length === 1 ? "复制错误信息" : `复制全部错误（${errors.length}）`}
    </button>
    {receipt && <span className="ui-toast-receipt" data-ok={receipt.ok} role="status">
      {receipt.ok ? `已复制 ${errors.length} 条错误` : "剪贴板不可用，可选中文字复制"}
    </span>}
  </>;

  // 将实现暴露给模块级单例（供非组件调用，如 invokeOrToast）
  useEffect(() => {
    toastImpl = addToast;
    dismissImpl = dismissByKey;
    return () => {
      if (toastImpl === addToast) toastImpl = null;
      if (dismissImpl === dismissByKey) dismissImpl = null;
    };
  }, [addToast, dismissByKey]);

  return (
    <ToastContext.Provider value={{ toast: addToast }}>
      {children}
      {/* Toast 容器：右下角堆叠，z-[2000] 在 Header 之上，错误项用 role=alert 走 assertive 播报 */}
      <div
        ref={stackRef}
        className="pointer-events-none fixed bottom-4 right-4 z-[2000] flex max-h-[calc(100dvh-2rem)] flex-col gap-2 overflow-y-auto toast-stack"
        role="region"
        aria-label="通知"
      >
        {(overflow > 0 || (!expandedErrors && errors.length > recentErrors.length)) && (
          <p className="pointer-events-auto self-end rounded-full border border-border bg-card/95 px-3 py-1 text-xs text-muted-foreground" role="status">
            {overflow > 0 && `另有 ${overflow} 条通知超出保留上限`}
            {overflow > 0 && !expandedErrors && errors.length > recentErrors.length && " · "}
            {!expandedErrors && errors.length > recentErrors.length && `${errors.length - recentErrors.length} 条错误已折叠，可查看错误`}
          </p>
        )}
        {errors.length > 1 && (
          <div className="ui-toast-tools pointer-events-auto">
            {errors.length > MAX_TOASTS && <button type="button" className="ui-toast-tool" onClick={() => setShowErrors(v => !v)} aria-expanded={expandedErrors}>
              <Icon name="chevronDown" className={expandedErrors ? "rotate-180" : ""} size={16} aria-hidden="true" />
              {expandedErrors ? "返回通知" : `查看错误（${errors.length}）`}
            </button>}
            {copyControl}
          </div>
        )}
        {visibleToasts.map((t) => (
          // FLIP 只移动槽位，避免覆盖通知自身的 transform 进退场。
          <div key={t.id}><ToastItemView item={t} onDismiss={removeToast}
            copyControl={t.variant === "error" && errors.length === 1 ? copyControl : undefined} /></div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

function ToastItemView({ item, onDismiss, copyControl }: { item: ToastItem; onDismiss: (id: number) => void; copyControl?: ReactNode }) {
  const [open, setOpen] = useState(true);
  const [interaction, setInteraction] = useState({ hover: false, focus: false });
  const { mounted, entered } = usePresence(open);
  const hidden = useAppHidden();
  const paused = interaction.hover || interaction.focus || hidden;
  // 错误留到用户关闭；其它类型按时长随字数放宽。
  const isError = item.variant === "error";
  const lifetime = isError ? 0 : item.action ? 8000 : Math.max(TOAST_LIFETIME, item.message.length * 90);
  const remaining = useRef(lifetime);

  // 计时归通知自身所有：手动关闭、卸载及暂停均清理同一个时钟。
  useEffect(() => {
    if (!open || paused || lifetime <= 0) return;
    const started = performance.now();
    const timer = window.setTimeout(() => setOpen(false), remaining.current);
    return () => {
      window.clearTimeout(timer);
      remaining.current = Math.max(0, remaining.current - (performance.now() - started));
    };
  }, [open, paused, lifetime]);

  useEffect(() => { if (!mounted) onDismiss(item.id); }, [mounted, item.id, onDismiss]);

  if (!mounted) return null;

  return (
    <div
      // 错误卡片点空白处不关：想全选复制时鼠标一按就没了。只有 × 能关。
      onClick={isError || item.action ? undefined : () => setOpen(false)}
      onMouseEnter={() => setInteraction(v => ({ ...v, hover: true }))}
      onMouseLeave={() => setInteraction(v => ({ ...v, hover: false }))}
      onFocusCapture={() => setInteraction(v => ({ ...v, focus: true }))}
      onBlurCapture={e => { if (!e.currentTarget.contains(e.relatedTarget)) setInteraction(v => ({ ...v, focus: false })); }}
      data-state={entered ? "open" : "closed"}
      data-exiting={!open || undefined}
      role={isError ? "alert" : "status"}
      className={`pointer-events-auto relative flex w-[320px] max-w-[calc(100vw-2rem)] items-start gap-2.5 overflow-hidden rounded-lg border px-3.5 pb-3.5 pt-3 text-sm font-medium shadow-pop backdrop-blur-md toast ${
        isError || item.action ? "cursor-default" : "cursor-pointer select-none"
      } ${
        isError ? "err" : item.variant === "warning" ? "warn" : ""
      } border-border bg-popover text-popover-foreground`}
    >
      <span
        aria-hidden="true"
        className={`grid h-[30px] w-[30px] shrink-0 place-items-center rounded-lg ${variantIconBoxes[item.variant]}`}
      >
        <Icon name={variantIcons[item.variant]} size={16} />
      </span>
      <div className="min-w-0 flex-1 py-1">
        <span className="ui-toast-message">{item.message}</span>
        {isError && item.raw && item.raw !== item.message && <details className="ui-toast-details">
          <summary>技术详情</summary>
          <pre>{item.raw}</pre>
        </details>}
        {(item.action || copyControl) && <div className="ui-toast-actions">
          {item.action && <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              item.action!.onClick();
              setOpen(false);
            }}
            className="ui-toast-tool border border-border"
          >
            {item.action.label}
          </button>}
          {copyControl}
        </div>}
      </div>
      <button
        onClick={(e) => {
          e.stopPropagation();
          setOpen(false);
        }}
        className="grid h-6 w-6 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        aria-label="关闭"
      >
        <Icon name="close" size={16} />
      </button>
      {/* CSS 与 JS 共用暂停条件，剩余时间不会在阅读通知时悄悄流逝。
          错误常驻、没有计时，也就不画这条进度线（否则它停满格会骗人）。 */}
      {lifetime > 0 && (
        <span
          aria-hidden
          className={`toast-countdown absolute bottom-0 left-0 h-[2.5px] rounded-full ${variantProgress[item.variant]}`}
          style={{ animationDuration: `${lifetime}ms`, animationPlayState: paused || !open ? "paused" : "running" }}
        />
      )}
    </div>
  );
}
