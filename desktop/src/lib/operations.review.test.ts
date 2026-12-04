import { beforeEach, expect, it } from "vitest";
import { beginOperation, clearCompletedOperations, getOperations, markOperationReviewed, operationNeedsReview } from "./operations";
beforeEach(() => clearCompletedOperations());
it("已查看独立于结果，重试新轮次重新待查看", () => {
  const first=beginOperation({key:"review",label:"比较"})!; first.finish("failed","网络中断");
  expect(operationNeedsReview(getOperations()[0])).toBe(true);
  markOperationReviewed(first.id);
  expect(getOperations()[0]).toMatchObject({state:"failed",detail:"网络中断"});
  expect(operationNeedsReview(getOperations()[0])).toBe(false);
  const next=beginOperation({key:"review",label:"比较"})!; next.finish("partial","已处理2项");
  expect(operationNeedsReview(getOperations()[1])).toBe(true);
  expect(operationNeedsReview(getOperations()[0])).toBe(false);
});
it("查看进行中任务不能提前消除以后失败的待查看状态", () => {
  const task=beginOperation({key:"future-review",label:"搬运"})!;
  markOperationReviewed(task.id);task.finish("failed","拒绝写入");
  expect(operationNeedsReview(getOperations()[0])).toBe(true);
});
