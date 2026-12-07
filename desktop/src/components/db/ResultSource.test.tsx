// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ViewActivityContext } from "../../lib/viewActivity";
vi.mock("./CodePreview", () => ({ CodePreview: () => <pre tabIndex={0}>select 1</pre> }));
vi.mock("./QueryReviewDialog", () => ({ QueryReviewDialog: () => null }));
vi.mock("./SqlParameterDialog", () => ({ SaveQueryTemplate: () => null }));
import { ResultSource } from "./ResultSource";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it("所属视图失活时关闭来源浮层，返回后不自动重开或抢焦点", async () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const render = (active: boolean) => root.render(<ViewActivityContext.Provider value={active}>
    <ResultSource snapshot={{ source: "查询 1", sql: "select 1", at: 1, complete: true, columns: [], rows: [] }} meta={null} />
  </ViewActivityContext.Provider>);
  const popover = () => document.querySelector('[role="dialog"][aria-label="查询来源"]');
  try {
    await act(async () => render(true));
    await act(async () => host.querySelector<HTMLButtonElement>("button")!.click());
    expect(popover()).not.toBeNull();
    const other = document.createElement("button"); host.append(other); other.focus();
    await act(async () => render(false));
    expect(popover()).toBeNull(); expect(document.activeElement).toBe(other);
    await act(async () => render(true));
    expect(popover()).toBeNull(); expect(document.activeElement).toBe(other);
  } finally { await act(async () => root.unmount()); host.remove(); }
});
