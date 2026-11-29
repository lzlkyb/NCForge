// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  showDocument: vi.fn(),
  onClose: vi.fn(),
  dock: {
    documentOpen: true,
    showDocument: vi.fn(),
    toolTab: { id: "logs", label: "日志排查", icon: "file", custom: false, onClose: vi.fn() },
  },
}));
mocks.dock.showDocument = mocks.showDocument;
mocks.dock.toolTab.onClose = mocks.onClose;
vi.mock("./WorkbenchDock", () => ({ useWorkbenchDock: () => mocks.dock }));
import { ToolTab } from "./ToolTab";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
const tab = () => host.querySelector<HTMLButtonElement>('[role="tab"]')!;
const close = () => host.querySelector<HTMLButtonElement>('[aria-label="关闭日志排查"]')!;
const key = (target: HTMLElement, value: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true, ...init });
  act(() => target.dispatchEvent(event));
  return event;
};

beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<ToolTab />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("ToolTab 语义与键盘", () => {
  it("关闭按钮是标签的兄弟控件，不再嵌套在 role=tab 内", () => {
    expect(tab().tagName).toBe("BUTTON");
    expect(tab().querySelector("button, a, input, select, textarea")).toBeNull();
    expect(tab().contains(close())).toBe(false);
    expect(close().parentElement).toBe(tab().parentElement);
    expect(tab().getAttribute("aria-selected")).toBe("true");
  });

  it("独立关闭和鼠标中键只关闭工具，不激活文档", () => {
    act(() => close().click());
    expect(mocks.onClose).toHaveBeenCalledTimes(1);
    expect(mocks.showDocument).not.toHaveBeenCalled();
    act(() => host.querySelector<HTMLElement>(".wb-tool-tab")!.dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true })));
    expect(mocks.onClose).toHaveBeenCalledTimes(2);
    expect(mocks.showDocument).not.toHaveBeenCalled();
  });

  it("Enter 与空格激活，Delete 关闭", () => {
    const enter = key(tab(), "Enter");
    expect(enter.defaultPrevented).toBe(true);
    expect(mocks.showDocument).toHaveBeenCalledTimes(1);
    const space = key(tab(), " ");
    expect(space.defaultPrevented).toBe(true);
    expect(mocks.showDocument).toHaveBeenCalledTimes(2);
    const del = key(tab(), "Delete");
    expect(del.defaultPrevented).toBe(true);
    expect(mocks.onClose).toHaveBeenCalledTimes(1);
  });

  it("IME 合成期间不激活也不关闭", () => {
    expect(key(tab(), "Enter", { isComposing: true }).defaultPrevented).toBe(false);
    expect(mocks.showDocument).not.toHaveBeenCalled();
    expect(mocks.onClose).not.toHaveBeenCalled();
    const legacy = new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true });
    Object.defineProperty(legacy, "keyCode", { value: 229 });
    act(() => tab().dispatchEvent(legacy));
    expect(legacy.defaultPrevented).toBe(false);
    expect(mocks.onClose).not.toHaveBeenCalled();
  });
});
