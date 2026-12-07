// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useResultEditCount } from "./useResultEditCount";
import { __resetEditsForTest, pendingForTab, pendingResultEdits, resultEditKey } from "../lib/dbDirtyEdits";
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

it("SQL 多结果集的未应用输入参与执行和关闭守卫，应用时交接草稿计数", () => {
  __resetEditsForTest();
  const host = document.createElement("div"), root = createRoot(host), close = vi.fn();
  let current!: ReturnType<typeof useResultEditCount>;
  function Probe({ drafts = 0, reviewing = false }: { drafts?: number; reviewing?: boolean }) {
    current = useResultEditCount(resultEditKey("sql", "r:set:1"), drafts, false, reviewing, close); return null;
  }
  try {
    act(() => root.render(<Probe />));
    act(() => current.onPendingChange(true));
    expect(pendingResultEdits("sql", "r")).toBe(1); expect(pendingForTab("sql")).toBe(1);
    act(() => root.render(<Probe reviewing />)); expect(close).not.toHaveBeenCalled();
    act(() => { current.onPendingChange(false); root.render(<Probe drafts={1} reviewing />); });
    expect(pendingResultEdits("sql", "r")).toBe(1); expect(close).not.toHaveBeenCalled();
    act(() => root.render(<Probe reviewing />));
    expect(pendingForTab("sql")).toBe(0); expect(close).toHaveBeenCalledOnce();
    act(() => current.onPendingChange(true)); expect(pendingForTab("sql")).toBe(1);
  } finally { act(() => root.unmount()); host.remove(); }
  expect(pendingForTab("sql")).toBe(0);
});
