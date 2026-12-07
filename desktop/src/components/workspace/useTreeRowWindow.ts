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
 * 其余层保留递归布局；滚动只读 scrollTop，尺寸变化时才重新测量。
 */
export function useTreeRowWindow(
  count: number,
  enabled: boolean,
  indexOfRow: (path: string) => number,
  layoutSnapshot?: unknown,
): TreeRowWindow {
  const hidden = useAppHidden();
  const elRef = useRef<HTMLDivElement | null>(null);
  const rowHRef = useRef(TREE_ROW_H);
  const geometry = useRef<{ host: HTMLElement; contentTop: number; height: number }>();
  const firstRowTopRef = useRef(0);
  const measuredWindow = useRef<{ top: number; height: number; rowH: number; count: number }>();
  const [state, setState] = useState(() => ({
    start: 0,
    // 首帧就切好：否则挂载那一下仍要建全部行，等于没省
    end: enabled ? Math.min(count, TREE_WINDOW_OVERSCAN * 2) : count,
    rowH: TREE_ROW_H,
  }));

  const compute = useCallback((remeasure = false) => {
    const el = elRef.current;
    if (!el) return;
    const host = geometry.current?.host ?? el.closest<HTMLElement>(".wb-tree-list");
    if (!host) return;
    if (remeasure || !geometry.current) {
      // 内容坐标不随滚动改变。避免每个 scroll 帧查询行高、强制结算整棵树的布局。
      const measured = el.querySelector<HTMLElement>(".wb-row")?.getBoundingClientRect().height ?? 0;
      if (measured > 1) rowHRef.current = measured;
      geometry.current = { host, contentTop: el.getBoundingClientRect().top - host.getBoundingClientRect().top + host.scrollTop, height: host.clientHeight };
    }
    const rowH = rowHRef.current;
    // 该层容器（`.wb-tree-branch`）的盒子顶部就是「本层第 0 项」在内容里的位置——
    // 窗口外的项由占位替代，但各行的内容位置不变。不要额外加 start*rowH：
    // 加了会让公式变成不动点振荡（滚到底算出中间某段）。
    const firstRowTop = geometry.current.contentTop - host.scrollTop;
    firstRowTopRef.current = firstRowTop;
    const height = geometry.current.height;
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
        // 跳到远处只挂载目标附近，不能把原窗口到目标之间的几千行全部补出来。
        if (index < lo || index >= hi) {
          lo = Math.max(0, index - TREE_WINDOW_OVERSCAN);
          hi = Math.min(count, index + TREE_WINDOW_OVERSCAN + 1);
        }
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
    geometry.current = undefined;
    // 从编辑 / 展开态返回时，state 可能仍是全量，旧的缓冲命中不能跳过首次重算。
    measuredWindow.current = undefined;
    let frame = 0;
    let initialFrame = 0;
    let needsMeasure = true;
    const schedule = (remeasure = false) => {
      needsMeasure ||= remeasure;
      if (frame || initialFrame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        compute(needsMeasure);
        needsMeasure = false;
      });
    };
    // 恢复页面时 DOM 刚解除隐藏；留一次布局机会再测量，避免在 commit 内强制整页布局。
    initialFrame = requestAnimationFrame(() => { initialFrame = 0; schedule(); });
    const onScroll = () => schedule();
    const invalidate = () => schedule(true);
    host.addEventListener("scroll", onScroll, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(invalidate);
    observer?.observe(host);
    // 上方兄弟展开会移动本层但不改变它自身高度；祖先分支尺寸负责使内容坐标失效。
    for (let branch: HTMLElement | null = el; branch && branch !== host; branch = branch.parentElement) {
      if (branch.classList.contains("wb-tree-branch") || branch === el) observer?.observe(branch);
    }
    const unsubscribeDensity = subscribeUiDensity(invalidate);
    return () => {
      host.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
      if (initialFrame) cancelAnimationFrame(initialFrame);
      observer?.disconnect();
      unsubscribeDensity();
    };
  }, [enabled, hidden, count, compute, layoutSnapshot]);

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
