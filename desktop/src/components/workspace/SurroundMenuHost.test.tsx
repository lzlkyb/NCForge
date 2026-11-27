// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SurroundMenuHost } from "./SurroundMenuHost";

const mocks = vi.hoisted(() => ({
  runSurround: vi.fn(),
  close: vi.fn(),
  state: { open: true, anchor: { left: 120, top: 200, bottom: 221 } },
}));

vi.mock("../../lib/surroundMenu", () => ({
  useSurroundMenu: () => mocks.state,
  closeSurroundMenu: mocks.close,
  runSurround: mocks.runSurround,
}));
vi.mock("../../lib/keymap", () => ({ getKeymap: () => "idea" }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

const render = async () => {
  await act(async () => root.render(<SurroundMenuHost />));
  // 组件在下一帧才抢焦点（让 Monaco 先完成它自己的 focus）
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
};
const input = () => container.querySelector("input") as HTMLInputElement;
const options = () => Array.from(container.querySelectorAll('[role="option"]'));
const press = async (key: string) => act(async () => {
  input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.state.open = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe("包围为浮层", () => {
  it("打开时列出全部包围方式，焦点在输入框", async () => {
    await render();
    expect(options()).toHaveLength(5);
    expect(document.activeElement).toBe(input());
  });

  it("关闭状态不渲染任何东西", async () => {
    mocks.state.open = false;
    await render();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it("靠近窗口底部时，过滤到无匹配和恢复列表都保持外框位置", async () => {
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(350);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => options().length ? 150 : 70);
    await render();
    const dialog = container.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.style.top).toBe("46px");
    expect(dialog.style.height).toBe("150px");

    for (const query of ["no-match", ""]) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), query);
        input().dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(options()).toHaveLength(query ? 0 : 5);
      expect(dialog.style.top).toBe("46px");
      expect(dialog.style.height).toBe("150px");
    }
  });

  it("↓ 之后 Enter 执行第二项（try），不是默认的第一项", async () => {
    await render();
    await press("ArrowDown");
    await press("Enter");
    expect(mocks.runSurround).toHaveBeenCalledWith("try");
  });

  it("↑ 从第一项绕到最后一项", async () => {
    await render();
    await press("ArrowUp");
    await press("Enter");
    expect(mocks.runSurround).toHaveBeenCalledWith("block");
  });

  it("Esc 关闭且不执行任何包围", async () => {
    await render();
    await press("Escape");
    expect(mocks.close).toHaveBeenCalled();
    expect(mocks.runSurround).not.toHaveBeenCalled();
  });

  it("底部提示按当前键位方案显示入口键", async () => {
    await render();
    expect(container.textContent).toContain("Ctrl+Alt+T");
  });
});
