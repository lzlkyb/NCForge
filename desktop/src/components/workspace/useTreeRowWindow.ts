import { useCallback, useEffect, useRef, useState } from "react";
import { useAppHidden } from "../../lib/appVisibility";
import { subscribeUiDensity } from "../../lib/uiDensity";
import { TREE_ROW_H, TREE_WINDOW_OVERSCAN, treeWindowRange } from "../../lib/treeWindowRange";
import { clearTreeRow, peekTreeRow, subscribeTreeRow } from "../../lib/treeRowReveal";

export interface TreeRowWindow {
  /** 挂到该层容器（`.wb-tree-branch`）上。 */
  ref: (node: HTMLDivElement | null) => void;
  /** 真正渲染区间 `[start, end)`。 */
  start: number;
  end: number;
  /** 上下占位高度，撑住整段滚动范围。 */
  spacerTop: number;
  spacerBottom: number;
  /** 该层第一行相对滚动视口顶部的 y（负数 = 已滚过去）。 */
  firstRowTop: number;
  rowH: number;
}

/**
 * 只渲染大目录里视口附近的行。
 *
 * 触发条件的判断在调用方（`treeWindowable`）；`enabled=false` 时恒返回全量，
 * 一切行为与改造前完全一致。
 *
 * 为什么不引入滚动库：树是递归 + 可变高行（成员行、SVN 作者行）混杂，通用虚拟列表
 * 要重写展平/定位/键盘三套逻辑。这里只对「单层 ≥200 项的纯文件目录」切片，
 * 其余层原样，代价仅限于一个 scroll 监听。
 */
export function useTreeRowWindow(
  count: number,
  enabled: boolean,
  indexOfRow: (path: string) => number,
): TreeRowWindow {
  const hidden = useAppHidden();
  const elRef = useRef<HTMLDivElement | null>(null);
  const rowHRef = useRef(TREE_ROW_H);
  const firstRowTopRef = useRef(0);
  const measuredWindow = useRef<{ top: number; height: number; rowH: number; count: number }>();
  const [state, setState] = useState(() => ({
    start: 0,
    // 首帧就切好：否则挂载那一下仍要建全部行，等于没省
    end: enabled ? Math.min(count, TREE_WINDOW_OVERSCAN * 2) : count,
    rowH: TREE_ROW_H,
  }));

  const compute = useCallback(() => {
    const el = elRef.current;
    if (!el) return;
    const host = el.closest<HTMLElement>(".wb-tree-list");
    if (!host) return;
    // 行高从真实行量：密度切到 comfortable 是 30px，写死会算错一屏的行数
    const row = el.querySelector<HTMLElement>(".wb-row");
    const measured = row?.getBoundingClientRect().height ?? 0;
    if (measured > 1) rowHRef.current = measured;
    const rowH = rowHRef.current;
    // 该层容器（`.wb-tree-branch`）的盒子顶部就是「本层第 0 项」在内容里的位置——
    // 窗口外的项由 spacer 顶替，但它们的**位置**不变。所以不要额外加 start*rowH：
    // 加了会让公式变成不动点振荡（滚到底算出中间某段）。
    const firstRowTop = el.getBoundingClientRect().top - host.getBoundingClientRect().top;
    firstRowTopRef.current = firstRowTop;
    const height = host.clientHeight;
    const previous = measuredWindow.current;
    const want = peekTreeRow();
    // 已挂载的缓冲区仍覆盖视口时沿用窗口；原生滚动不必每移一行就重排整组文件行。
    if (!want && previous?.count === count && previous.height === height && previous.rowH === rowH &&
      Math.abs(previous.top - firstRowTop) <= TREE_WINDOW_OVERSCAN * rowH / 2) return;
    measuredWindow.current = { top: firstRowTop, height, rowH, count };
    const { start, end } = treeWindowRange(firstRowTop, height, count, rowH);
    // 被键盘 / 定位点名的行必须在窗口里，否则 `getElementById` 找不到它，滚动与闪烁全失效
    let lo = start;
    let hi = end;
    if (want) {
      const index = indexOfRow(want);
      if (index >= 0) {
        lo = Math.max(0, Math.min(lo, index - TREE_WINDOW_OVERSCAN));
        hi = Math.min(count, Math.max(hi, index + TREE_WINDOW_OVERSCAN + 1));
        clearTreeRow(want);
      }
    }
    setState((prev) => (prev.start === lo && prev.end === hi && Math.abs(prev.rowH - rowH) < 0.5 ? prev : { start: lo, end: hi, rowH }));
  }, [count, indexOfRow]);

  useEffect(() => {
    if (!enabled) {
      setState((prev) => (prev.start === 0 && prev.end === count ? prev : { start: 0, end: count, rowH: prev.rowH }));
      return;
    }
    if (hidden) return;
    const el = elRef.current;
    const host = el?.closest<HTMLElement>(".wb-tree-list");
    if (!host) return;
    let frame = 0;
    let initialFrame = 0;
    const schedule = () => {
      if (frame || initialFrame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        compute();
      });
    };
    // 恢复页面时 DOM 刚解除隐藏；留一次布局机会再测量，避免在 commit 内强制整页布局。
    initialFrame = requestAnimationFrame(() => { initialFrame = 0; schedule(); });
    host.addEventListener("scroll", schedule, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(host);
    if (el) observer?.observe(el);
    const unsubscribeDensity = subscribeUiDensity(schedule);
    return () => {
      host.removeEventListener("scroll", schedule);
      if (frame) cancelAnimationFrame(frame);
      if (initialFrame) cancelAnimationFrame(initialFrame);
      observer?.disconnect();
      unsubscribeDensity();
    };
  }, [enabled, hidden, count, compute]);

  // 有行被点名（键盘 End / 自动定位）而它不在窗口里：立刻重算一次
  useEffect(() => {
    if (!enabled || hidden) return;
    return subscribeTreeRow(compute);
  }, [enabled, hidden, compute]);

  const ref = useCallback((node: HTMLDivElement | null) => {
    elRef.current = node;
  }, []);

  return enabled
    ? {
        ref,
        start: state.start,
        end: state.end,
        spacerTop: state.start * state.rowH,
        spacerBottom: (count - state.end) * state.rowH,
        firstRowTop: firstRowTopRef.current,
        rowH: state.rowH,
      }
    : { ref, start: 0, end: count, spacerTop: 0, spacerBottom: 0, firstRowTop: 0, rowH: state.rowH };
}
