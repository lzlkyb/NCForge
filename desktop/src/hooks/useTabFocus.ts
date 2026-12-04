import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useTabReflow } from "./useTabReflow";
import type { TabMeta } from "../lib/workspaceSession";

export function useTabFocus({
  tabs,
  activePath,
  onSelect,
  onClose,
  showCode,
}: {
  tabs: TabMeta[];
  activePath: string | null;
  onSelect: (path: string) => void;
  onClose: (path: string) => boolean | void;
  showCode?: () => void;
}) {
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const pendingCloseFocus = useRef<{ path: string; sibling: string | null } | null>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const tabSignature = tabs.map((tab) => tab.path).join("|");
  useTabReflow(stripRef, tabSignature);

  useEffect(() => {
    const el = activePath ? tabRefs.current.get(activePath) : null;
    const strip = el?.closest(".wb-tabs-scroll");
    if (!el || !strip) return;
    const reveal = () => {
      const width = strip.clientWidth;
      if (!width) return;
      const tab = el.getBoundingClientRect();
      const left = tab.left - strip.getBoundingClientRect().left - strip.clientLeft;
      const right = left + tab.width;
      if (tab.width > width) strip.scrollLeft += left;
      else if (left < 0) strip.scrollLeft += left - 8;
      else if (right > width) strip.scrollLeft += right - width + 8;
    };
    // 读几何推迟到下一帧。effect 里同步读 `getBoundingClientRect()` 时 DOM 刚大改、
    // 布局还是脏的，浏览器必须当场把**整页**布局做完——而且是在 React 的 commit 里，
    // 直接顶长任务（files 页 30 个标签条元素，打桩实测单次 54–74ms；其余页没有标签条
    // 所以不疼）。rAF 回调前浏览器已完成布局，这里再读只是走缓存，写 scrollLeft 也仍在
    // 绘制之前，定位结果一样，只是晚一帧。
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; reveal(); });
    };
    schedule();
    if (typeof ResizeObserver === "undefined") return () => { if (frame) cancelAnimationFrame(frame); };
    const observer = new ResizeObserver(schedule);
    observer.observe(strip);
    observer.observe(el);
    return () => { if (frame) cancelAnimationFrame(frame); observer.disconnect(); };
  }, [activePath, tabs.length]);

  useEffect(() => {
    const pending = pendingCloseFocus.current;
    if (!pending || tabs.some((tab) => tab.path === pending.path)) return;
    pendingCloseFocus.current = null;
    const target = pending.sibling ?? activePath;
    if (target) tabRefs.current.get(target)?.focus();
  }, [activePath, tabs]);

  const closeTab = (path: string, i: number) => {
    const sibling = tabs[i + 1]?.path ?? tabs[i - 1]?.path;
    const closed = onClose(path);
    if (closed === false) {
      pendingCloseFocus.current = { path, sibling };
      return;
    }
    pendingCloseFocus.current = null;
    if (sibling) requestAnimationFrame(() => tabRefs.current.get(sibling)?.focus());
  };

  const onTabKey = (e: ReactKeyboardEvent<HTMLButtonElement>, i: number, path: string) => {
    if (e.target !== e.currentTarget || e.nativeEvent.isComposing || e.keyCode === 229) return;
    const last = tabs.length - 1;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onSelect(path);
      showCode?.();
      return;
    }
    if (e.key === "Delete") {
      e.preventDefault();
      closeTab(path, i);
      return;
    }
    let next = -1;
    if (e.key === "ArrowRight") next = i >= last ? 0 : i + 1;
    else if (e.key === "ArrowLeft") next = i <= 0 ? last : i - 1;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = last;
    if (next < 0) return;
    e.preventDefault();
    const target = tabs[next];
    onSelect(target.path);
    showCode?.();
    tabRefs.current.get(target.path)?.focus({ preventScroll: true });
  };

  return { tabRefs, stripRef, closeTab, onTabKey };
}