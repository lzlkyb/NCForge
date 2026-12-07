import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../ui/icon";
import { usePresence } from "../../hooks/usePresence";
import { usePrefersReducedMotion } from "../../hooks/usePrefersReducedMotion";
import { useAppHidden } from "../../lib/appVisibility";
import { applyMotionPreference } from "../../lib/motionPreference";
import { canCancelOperation, cancelOperation, type Operation } from "../../lib/operations";

const OPEN_EVENT = "db-query-details-open";
/** Non-modal: inspection never takes the editor or query hostage. */
export function DbQueryDetails({ operation, sql }: { operation: Operation; sql?: string }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const id = useId();
  const hidden = useAppHidden();
  const reduced = usePrefersReducedMotion();
  const visible = open && !hidden;
  const presence = usePresence(visible);
  const close = () => { setOpen(false); trigger.current?.focus(); };
  useEffect(() => { if (hidden) setOpen(false); }, [hidden]);
  useEffect(() => {
    const otherOpened = (event: Event) => { if ((event as CustomEvent<string>).detail !== id) setOpen(false); };
    window.addEventListener(OPEN_EVENT, otherOpened);
    return () => window.removeEventListener(OPEN_EVENT, otherOpened);
  }, [id]);
  useEffect(() => {
    if (!visible) return;
    closeButton.current?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault(); setOpen(false); trigger.current?.focus();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [visible]);
  const running = operation.endedAt === undefined;
  const systemReduced = !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const state = running ? operation.state === "cancelling" ? "等待数据库停止确认" : operation.phase
    : operation.state === "cancelled" ? "执行已停止" : operation.state === "failed" ? "执行失败" : operation.state === "partial" ? "部分完成" : "执行完成";
  return <>
    <button ref={trigger} type="button" className="dbx-btn ghost dbq-details-trigger" aria-label="本次查询详情" aria-expanded={visible} aria-controls={visible ? id : undefined}
      onClick={() => { if (visible) close(); else { window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: id })); setOpen(true); } }}><Icon name="info" size={16} /></button>
    {presence.mounted && !hidden && createPortal(<aside id={id} className="dbq-details" data-entered={presence.entered || undefined} role="dialog" aria-label="本次查询详情">
      <header><strong>本次查询详情</strong><button ref={closeButton} className="dbx-btn ghost" type="button" aria-label="关闭查询详情" onClick={close}><Icon name="close" size={16} /></button></header>
      <p className="dbq-detail-state" role="status">{state}</p>
      <dl><dt>来源</dt><dd>{operation.scope ?? operation.label}</dd><dt>开始时间</dt><dd>{new Date(operation.startedAt).toLocaleTimeString()}</dd>
        {operation.progress && <><dt>已处理</dt><dd>{operation.progress.done}{operation.progress.total !== undefined && ` / ${operation.progress.total}`} {operation.progress.unit ?? "条"}</dd></>}
      </dl>
      {sql && <pre aria-label="本次执行的 SQL"><code>{sql}</code></pre>}
      {operation.detail && <p>{operation.detail}</p>}
      {running && <p>可继续编辑和查看结果。关闭详情不会停止查询。</p>}
      <label className="dbq-reduce"><input type="checkbox" checked={reduced} disabled={systemReduced} onChange={e => applyMotionPreference(e.target.checked ? "reduce" : "system")} />减弱动态效果{systemReduced && "（跟随系统）"}</label>
      {running && canCancelOperation(operation.id) && <button type="button" className="dbx-btn" disabled={operation.state === "cancelling"} onClick={() => void cancelOperation(operation.id)}><Icon name="stop" size={16} />{operation.state === "cancelling" ? "等待停止确认" : "停止查询"}</button>}
    </aside>, document.body)}
  </>;
}
