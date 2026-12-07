import { expect, it } from "vitest";
import { gridCellIssue } from "./gridCellValidation";
import { planGridPaste } from "./gridPaste";
const column = (type: string) => ({ name: "VALUE", type, precision: 0, scale: 0 });
it("拒绝非法数字，保留高精度值、科学计数与 NULL", () => {
  for (const v of ["abc", "NaN", "Infinity", "1,000", " "]) expect(gridCellIssue(column("NUMBER"), v)).toBeTruthy();
  for (const v of [null, "123456789012345678901234567890", "-.2", "2e-3"]) expect(gridCellIssue(column("NUMBER"), v)).toBeUndefined();
});
it("日期遵循写回格式，检查日历与时间范围", () => {
  for (const v of ["2026-02-29", "2026-04-31", "2026-13-01", "2026-12-01 24:00:00", "yesterday"]) expect(gridCellIssue(column("DATE"), v)).toBeTruthy();
  for (const v of ["2024-02-29", "2026-12-04", "2026-12-04T12:30", "2026-12-04 12:30:59.123"]) expect(gridCellIssue(column("TIMESTAMP"), v)).toBeUndefined();
});
it("类型错误进入受阻计划，后续有效数字不前移", () => {
  const plan = planGridPaste([["abc", "99"]], { r: 0, c: 0 }, null, [0], [0, 1], () => true, undefined, (_, v) => gridCellIssue(column("NUMBER"), v));
  expect(plan.total).toBe(2); expect(plan.blocked).toHaveLength(1);
  expect(plan.cells).toEqual([{ row: 0, col: 1, value: "99" }]);
});
