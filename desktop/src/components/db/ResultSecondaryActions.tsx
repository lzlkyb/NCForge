import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../ui/icon";
import { useViewActive } from "../../lib/viewActivity";
import { isImeComposing } from "../../lib/utils";

/** 次要操作在视口内展开，短结果区不会裁切。子组件保活，让其弹窗及比对状态独立于浮层。 */
export function ResultSecondaryActions({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0, maxHeight: 0 });
  const anchor = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null);
  const active = useViewActive();
  useEffect(() => { if (!active) setOpen(false); }, [active]);
  useLayoutEffect(() => {
    if (!open || !anchor.current || !panel.current) return;
    const box = anchor.current.getBoundingClientRect(), menu = panel.current, edge = 8;
    const above = box.top - edge, below = window.innerHeight - box.bottom - edge - 4;
    const up = menu.scrollHeight > below && above > below;
    setPosition({ left: Math.max(edge, Math.min(box.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - edge)),
      top: up ? Math.max(edge, box.top - Math.min(menu.scrollHeight, above) - 4) : box.bottom + 4, maxHeight: Math.max(0, up ? above - 4 : below) });
    menu.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      const target = event.target;
      // 子操作的菜单、来源浮层和弹窗也通过 portal 展示；保留父入口供它们关闭后返回。
      if (target instanceof Element && target.closest('[role="menu"],[role="dialog"]') && !panel.current?.contains(target)) return;
      if (!panel.current?.contains(target as Node) && !anchor.current?.contains(target as Node)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "Escape" || isImeComposing(event)) return;
      event.preventDefault(); setOpen(false); anchor.current?.focus({ preventScroll: true });
    };
    const resize = () => setOpen(false);
    window.addEventListener("mousedown", outside, true); window.addEventListener("focusin", outside);
    window.addEventListener("keydown", key); window.addEventListener("resize", resize); window.addEventListener("scroll", outside, true);
    return () => {
      window.removeEventListener("mousedown", outside, true); window.removeEventListener("focusin", outside);
      window.removeEventListener("keydown", key); window.removeEventListener("resize", resize); window.removeEventListener("scroll", outside, true);
    };
  }, [open]);
  return <>
    <button ref={anchor} type="button" className="dbx-ibtn" aria-label="更多结果操作" title="更多结果操作" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(value => !value)}><Icon name="more" size={16} /></button>
    {createPortal(<div ref={panel} hidden={!open} className="dbx-result-secondary-popover" role="dialog" aria-label="更多结果操作" style={position}>{children}</div>, document.body)}
  </>;
}
