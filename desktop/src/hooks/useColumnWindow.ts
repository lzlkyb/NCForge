import { useMemo, useRef } from "react";
import { columnViewport, retainColumnViewport, shouldRenderAllColumns } from "../lib/gridViewport";

/**
 * 结果网格的横向列窗口。
 *
 * 两档：列 × 行窗口落在预算内 → 全部列常驻，横向滚动纯 CSS 平移，一个组件都不重渲染；
 * 超预算 → 按 `padX` 缓冲虚拟化，并由调用方在 scroll 事件里同步提交（见 `ResultGrid`）。
 *
 * 这段逻辑单独成 hook 是因为它自带两个跨渲染的 ref（窗口缓存 / 已提交的横向偏移），
 * 和行布局、选区、编辑都不共享状态 —— 留在组件里只会把渲染体挤到看不清。
 */
export function useColumnWindow({ visible, ws, frozen, columns, rowWidth, rowWindow, scroll }: {
  visible: number[];
  ws: number[];
  frozen: string[];
  columns: { name: string }[];
  /** 行号列宽度：列偏移要从它之后开始算。 */
  rowWidth: number;
  /** 当前参与渲染的行数（行虚拟化窗口大小），决定列预算。 */
  rowWindow: number;
  scroll: { left: number; width: number };
}) {
  const frozenColumns = useMemo(() => new Set(visible.filter(c => frozen.includes(columns[c].name))), [visible, columns, frozen]);
  const fullColumns = useMemo(() => columnViewport(visible, ws, frozenColumns, 0, Infinity, rowWidth, { renderAll: true }),
    [visible, ws, frozenColumns, rowWidth]);
  const renderAll = shouldRenderAllColumns(visible.length, rowWindow);
  /**
   * 超预算仍虚拟化时的横向缓冲：按一屏宽留，别按 200px 留。
   *
   * 窗口替换时被卸载的都是缓冲带外缘的列，已经滚出视口看不见；新列在进入视口之前
   * 就挂好了。缓冲太小的话，一次 100px 的位移就会把视口边缘的列换掉。
   */
  const padX = Math.max(600, Math.round(scroll.width * 0.75));
  const cache = useRef<ReturnType<typeof columnViewport>>([]);
  const viewport = useMemo(() => renderAll ? fullColumns
    : (cache.current = retainColumnViewport(cache.current,
      columnViewport(visible, ws, frozenColumns, scroll.left, scroll.width, rowWidth, { padLeft: padX, padRight: padX }))),
    [renderAll, fullColumns, visible, ws, frozenColumns, scroll.left, scroll.width, rowWidth, padX]);
  return {
    frozenColumns,
    fullColumns,
    viewport,
    renderAll,
    padX,
    /** 已经提交给渲染的横向偏移：判「这次滚动要不要换窗口」用，不看可能落后的 state。 */
    committedLeft: useRef(0),
  };
}

/** 单元格定位样式：吸顶列 sticky、其余绝对定位。每次渲染建一次表，别在单元格里调。 */
export function cellStyleOf(viewport: ReturnType<typeof columnViewport>) {
  const byColumn = new Map(viewport.map(col => [col.column, col]));
  return (c: number) => {
    const col = byColumn.get(c)!;
    return {
      width: col.width,
      position: col.frozen ? "sticky" as const : "absolute" as const,
      left: col.frozen ? col.sticky : col.left,
      ...(col.frozen ? { zIndex: 2 } : {}),
    };
  };
}
