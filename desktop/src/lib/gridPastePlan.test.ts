import { expect, it } from "vitest";
import { planGridPaste } from "./gridPaste";

it("粘贴计划逐格记录阻止原因，不把主键后面的值向前挪", () => {
  const plan = planGridPaste([["a", "b", "c"]], { r: 5, c: 0 }, null, [5], [0, 2], c => c !== 0, () => "主键列");
  expect(plan.total).toBe(3);
  expect(plan.cells).toEqual([{ row: 5, col: 2, value: "b" }]);
  expect(plan.blocked.map(b => b.reason)).toEqual(["主键列", "超出已加载的行或可见列"]);
});

it("单值填充选区也计算不能编辑的格子", () => {
  const plan = planGridPaste([[null]], { r: 0, c: 0 }, { rowStart: 0, rowEnd: 1, colStart: 0, colEnd: 1 }, [0, 1], [0, 1], c => c === 1);
  expect(plan.total).toBe(4);
  expect(plan.cells).toHaveLength(2);
  expect(plan.blocked).toHaveLength(2);
});
