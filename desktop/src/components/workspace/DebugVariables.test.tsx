// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DebugVariables } from "./DebugVariables";

const mocks = vi.hoisted(() => ({
  retryVariables: vi.fn(),
  retryVariableContext: vi.fn(),
  scopeRead: { loading: false, loaded: false, error: null as string | null },
}));
vi.mock("../../lib/debugSession", () => ({
  expandVariables: vi.fn(),
  retryVariables: mocks.retryVariables,
  retryVariableContext: mocks.retryVariableContext,
  setVariableValue: vi.fn(),
  useDebugSnapshot: () => ({ scopeRead: mocks.scopeRead }),
  watchField: vi.fn(),
}));
vi.mock("../../lib/errorToast", () => ({ errorToast: vi.fn() }));
vi.mock("../ui/toast", () => ({ toast: vi.fn() }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  mocks.retryVariables.mockReset();
  mocks.retryVariableContext.mockReset();
  mocks.scopeRead = { loading: false, loaded: false, error: null };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("DebugVariables 读取状态", () => {
  it("作用域读取中显示加载状态", async () => {
    mocks.scopeRead = { loading: true, loaded: false, error: null };
    await act(async () => root.render(<DebugVariables paused scopes={[]} variables={{}} />));
    expect(host.querySelector('[role="status"]')?.textContent).toContain("读取变量");
    expect(host.textContent).not.toContain("没有作用域");
  });

  it("合法空作用域显示空状态，不伪装成一直加载", async () => {
    mocks.scopeRead = { loading: false, loaded: true, error: null };
    await act(async () => root.render(<DebugVariables paused scopes={[]} variables={{}} />));
    expect(host.textContent).toContain("（没有作用域）");
    expect(host.querySelector('[role="status"]')).toBeNull();
  });

  it("作用域读取失败显示原因与可点击重试", async () => {
    mocks.scopeRead = { loading: false, loaded: false, error: "scopes unavailable" };
    await act(async () => root.render(<DebugVariables paused scopes={[]} variables={{}} />));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("scopes unavailable");
    expect(host.textContent).not.toContain("没有作用域");
    await act(async () => host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
    expect(mocks.retryVariableContext).toHaveBeenCalledOnce();
  });

  it("读取失败显示原因与重试，不伪装成没有变量", async () => {
    await act(async () => root.render(
      <DebugVariables paused scopes={[{ name: "Locals", variablesReference: 1, expensive: false }]}
        variables={{}} variableReads={{ 1: { loading: false, loaded: false, error: "adapter unavailable" } }} />,
    ));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("adapter unavailable");
    expect(host.textContent).not.toContain("（没有变量）");
    await act(async () => host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
    expect(mocks.retryVariables).toHaveBeenCalledWith(1);
  });

  it("只有成功读到的空数组才显示没有变量", async () => {
    await act(async () => root.render(
      <DebugVariables paused scopes={[{ name: "Locals", variablesReference: 1, expensive: false }]}
        variables={{ 1: [] }} variableReads={{ 1: { loading: false, loaded: true, error: null } }} />,
    ));
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain("（没有变量）");
  });
});
