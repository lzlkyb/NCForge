export function selectionBounds(order: number[], visible: number[], selection: { anchor: {r:number;c:number}; end: {r:number;c:number} } | null) {
  if (!selection) return null;
  const a = order.indexOf(selection.anchor.r), b = order.indexOf(selection.end.r);
  const c = visible.indexOf(selection.anchor.c), d = visible.indexOf(selection.end.c);
  return Math.min(a,b,c,d) < 0 ? null : { rowStart: Math.min(a,b), rowEnd: Math.max(a,b), colStart: Math.min(c,d), colEnd: Math.max(c,d) };
}
/**
 * 一个结果网格愿意为「全部列常驻」付的 DOM 预算（可见行 × 列数）。
 *
 * 行虚拟化已经把 DOM 压到几十行，列再虚拟化省下的那点内存，换来的是拖一次横向
 * 滚动条就整窗替换 —— 浏览器先按新的 `scrollLeft` 绘制、React 后一帧才挂上新列，
 * 中间就是肉眼可见的空白。原生控件（SWT Table / Qt View）从不这样，因为它们的列
 * 一直都在。预算内就照它们做。
 */
// 100 列常驻在纵向换窗时每帧重建数千格，生产压力采样 P95 达 100ms。
// 保留普通窄表的原生横滚；宽表复用已有带缓冲的双向窗口。
export const ALL_COLUMNS_CELL_BUDGET = 1500;

/** 列数 × 当前行窗口是否落在预算内 —— 是则不虚拟化列，横向滚动完全不进 JS。 */
export function shouldRenderAllColumns(columnCount: number, rowWindow: number) {
  return columnCount > 0 && columnCount * Math.max(1, rowWindow) <= ALL_COLUMNS_CELL_BUDGET;
}

export interface ColumnViewportOptions {
  /** 全部列常驻：不按横向视口裁剪。 */
  renderAll?: boolean;
  /** 视口左侧额外保留的像素（滚动方向的背侧）。 */
  padLeft?: number;
  /** 视口右侧额外保留的像素（滚动方向的前方）。 */
  padRight?: number;
}

/**
 * 算出要常驻 DOM 的列。
 *
 * 默认左右各多留 200px。宽表下调用方要把它放大到接近一屏宽：窗口内已有的列不重建，
 * 新列在滚进来之前就已经挂载，才不会露出背景色。
 */
export function columnViewport(visible: number[], widths: number[], frozen: Set<number>, left: number, width: number, rowWidth: number, options: ColumnViewportOptions = {}) {
  const { renderAll = false, padLeft = 200, padRight = 200 } = options;
  let offset = rowWidth, frozenOffset = rowWidth;
  return visible.map((column, index) => {
    const item = { column, index, left: offset, sticky: frozenOffset, width: widths[column], frozen: frozen.has(column) };
    offset += item.width;
    if (item.frozen) frozenOffset += item.width;
    return item;
  }).filter(c => c.frozen || renderAll || c.left + c.width >= left - padLeft && c.left <= left + width + padRight);
}

/** Pixel scrolling inside the same column window must not invalidate every retained row. */
export function retainColumnViewport(previous: ReturnType<typeof columnViewport>, next: ReturnType<typeof columnViewport>) {
  return previous.length === next.length && previous.every((a, i) => {
    const b = next[i];
    return a.column === b.column && a.index === b.index && a.width === b.width &&
      a.left === b.left && a.sticky === b.sticky && a.frozen === b.frozen;
  }) ? previous : next;
}
