import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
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
  const elRef = useRef<HTMLDivElement | null>(null);
  const rowHRef = useRef(TREE_ROW_H);
  const firstRowTopRef = useRef(0);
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
    const { start, end } = treeWindowRange(firstRowTop, host.clientHeight, count, rowH);
    // 被键盘 / 定位点名的行必须在窗口里，否则 `getElementById` 找不到它，滚动与闪烁全失效
    const want = peekTreeRow();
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

  // ref 回调要能在挂载后回调最新一次 compute（它的依赖会随 kids 变）
  const computeRef = useRef(compute);
  computeRef.current = compute;

  useLayoutEffect(() => {
    if (!enabled) {
      setState((prev) => (prev.start === 0 && prev.end === count ? prev : { start: 0, end: count, rowH: prev.rowH }));
      return;
    }
    compute();
    const el = elRef.current;
    const host = el?.closest<HTMLElement>(".wb-tree-list");
    if (!host) return;
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        compute();
      });
    };
    host.addEventListener("scroll", schedule, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(host);
    if (el) observer?.observe(el);
    return () => {
      host.removeEventListener("scroll", schedule);
      if (frame) cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [enabled, count, compute]);

  // 有行被点名（键盘 End / 自动定位）而它不在窗口里：立刻重算一次
  useEffect(() => {
    if (!enabled) return;
    return subscribeTreeRow(compute);
  }, [enabled, compute]);

  const ref = useCallback((node: HTMLDivElement | null) => {
    elRef.current = node;
    // 首帧的 useLayoutEffect 早于这个 ref 回调（loading/骨架先渲染、branch 后挂），
    // 那次 compute 拿不到元素。挂载后再算一次，否则窗口永远停在初始区间。
    if (node) requestAnimationFrame(() => computeRef.current());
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
