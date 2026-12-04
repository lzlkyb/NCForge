/**
 * 大目录的渲染窗口：算出「这一层该真正渲染哪一段行」。
 *
 * 为什么需要：`TreeRowChunks` 给每 50 行包一层 `content-visibility:auto`，那只是
 * **布局层**窗口化——屏幕外不排版不绘制，但 React 已经建好了全部行组件与 DOM 节点。
 * 同一进程实测（删掉 2850 行 DOM，切到代码页的提交时间）：3000 行 145ms → 150 行 113ms，
 * 整棵树不可见 110ms。也就是说这 30ms 全部花在「浏览器要处理这 3000 个节点」上，
 * 而把行数降到 ~150 就已经拿到全部收益，不必精确到像素。
 *
 * 只对大目录生效：单层 ≥200 项、且没有可变高行（Java 成员行、SVN 作者行）才切；
 * 递归结构、包视图、内联编辑行一律保持原样。
 */
/** 低于这个行数就别切：切片自己的重排成本会盖过收益。 */
export const TREE_WINDOW_MIN = 200;
/** 上下各多渲染的行数。取 40 ≈ 一屏，够覆盖快速滚轮与一次程序化跳转。 */
export const TREE_WINDOW_OVERSCAN = 40;
/** standard 密度行高；comfortable 是 30px，运行时从真实行量，量不到才用它。 */
export const TREE_ROW_H = 27;

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/**
 * `firstRowTop` 是该层第 0 行相对滚动视口顶部的 y（负数 = 已经滚过去）。
 * 返回左闭右开的 `[start, end)`。
 */
export function treeWindowRange(firstRowTop: number, viewportHeight: number, count: number, rowH: number) {
  if (count <= 0 || rowH <= 0 || viewportHeight <= 0) return { start: 0, end: Math.max(0, count) };
  const start = clamp(Math.floor(-firstRowTop / rowH) - TREE_WINDOW_OVERSCAN, 0, count);
  const end = clamp(Math.ceil((viewportHeight - firstRowTop) / rowH) + TREE_WINDOW_OVERSCAN, start, count);
  return { start, end };
}

/** 是否值得切这一层：大目录 + 行高固定。 */
export function treeWindowable(count: number, variableHeightRows: boolean): boolean {
  return !variableHeightRows && count >= TREE_WINDOW_MIN;
}
