import { describe, it, expect } from "vitest";
import { columnViewport, retainColumnViewport, selectionBounds, shouldRenderAllColumns } from "./gridViewport";
describe("wide result viewport", () => {
  it("keeps column identity until scrolling changes the window, width or frozen geometry", () => {
    const columns = Array.from({ length: 100 }, (_, i) => i), widths = columns.map(() => 100);
    const before = columnViewport(columns, widths, new Set([0]), 0, 600, 40);
    expect(retainColumnViewport(before, columnViewport(columns, widths, new Set([0]), 10, 600, 40))).toBe(before);
    expect(retainColumnViewport(before, columnViewport(columns, widths, new Set([0]), 500, 600, 40))).not.toBe(before);
    expect(retainColumnViewport(before, columnViewport(columns, widths, new Set([0, 1]), 0, 600, 40))).not.toBe(before);
    widths[0] = 120;
    expect(retainColumnViewport(before, columnViewport(columns, widths, new Set([0]), 0, 600, 40))).not.toBe(before);
  });
  it("renders only intersecting columns and retains frozen columns with stable logical indices", () => {
    const visible=Array.from({length:200},(_,i)=>i), widths=visible.map(()=>100);
    const result=columnViewport(visible,widths,new Set([0,1]),5000,600,40);
    expect(result.length).toBeLessThan(15);
    expect(result.slice(0,2).map(c=>c.column)).toEqual([0,1]);
    expect(result[1].sticky).toBe(140);
    expect(result.some(c=>c.column===50 && c.index===50 && c.left===5040)).toBe(true);
    expect(result.some(c=>c.column===190)).toBe(false);
  });
  it("computes reversed selection bounds in displayed order without allocating selected rows", () => {
    expect(selectionBounds([4,2,7],[3,1,9],{anchor:{r:7,c:9},end:{r:4,c:1}})).toEqual({rowStart:0,rowEnd:2,colStart:1,colEnd:2});
    expect(selectionBounds([4],[3],{anchor:{r:0,c:3},end:{r:4,c:3}})).toBeNull();
  });
});

describe("列虚拟化的观感守卫", () => {
  const visible = Array.from({ length: 200 }, (_, i) => i);
  const widths = visible.map(() => 100);
  const rowWidth = 40;

  it("预算内的结果表不虚拟化列：拖滚动条时每一个列都已在 DOM 里", () => {
    // 普通窄表保持常驻；100 列宽表即使行窗口较短也应裁掉屏幕外列。
    expect(shouldRenderAllColumns(25, 60)).toBe(true);
    expect(shouldRenderAllColumns(26, 60)).toBe(false);
    expect(shouldRenderAllColumns(100, 21)).toBe(false);
    expect(shouldRenderAllColumns(0, 60)).toBe(false);
    expect(columnViewport(visible, widths, new Set([0]), 5000, 600, rowWidth, { renderAll: true })).toHaveLength(200);
  });

  it("超预算虚拟化时，任意滚动位置下可视列的 DOM 都已在窗口里", () => {
    const pad = 600;
    const at = (left: number) => columnViewport(visible, widths, new Set([0]), left, 600, rowWidth, { padLeft: pad, padRight: pad });
    expect(at(0).length).toBeLessThan(20);
    for (let left = 0; left <= 12000; left += 100) {
      const columns = new Set(at(left).map(c => c.column));
      for (const c of visible) {
        const x = rowWidth + c * 100;
        if (x + 100 <= left || x >= left + 600) continue;
        expect(columns.has(c), `left=${left} 的可视列 ${c} 没有挂载`).toBe(true);
      }
    }
  });

  it("缓冲宽于一次窗口更新阈值：重渲染晚一帧时，旧窗口仍盖住新的可视区", () => {
    const pad = 600, viewWidth = 600, commit = pad / 2;
    for (let left = 0; left <= 12000; left += 100) {
      const mounted = new Set(columnViewport(visible, widths, new Set([0]), left, viewWidth, rowWidth, { padLeft: pad, padRight: pad }).map(c => c.column));
      const moved = left + commit;
      for (const c of visible) {
        const x = rowWidth + c * 100;
        if (x + 100 <= moved || x >= moved + viewWidth) continue;
        expect(mounted.has(c), `left=${left} 滚到 ${moved} 后列 ${c} 露白`).toBe(true);
      }
    }
  });
});
