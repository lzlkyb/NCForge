// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DebugConsole } from "./DebugConsole";

const mocks = vi.hoisted(() => ({ evaluateConsole: vi.fn(), clearConsole: vi.fn() }));
vi.mock("../../lib/debugSession", () => ({
  clearConsole: mocks.clearConsole,
  evaluateConsole: mocks.evaluateConsole,
}));
vi.mock("../ui/toast", () => ({ toast: vi.fn() }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  mocks.evaluateConsole.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("输入法组词 Enter 不上交，组词结束后的 Enter 才求值", async () => {
  await act(async () => root.render(<DebugConsole paused entries={[]} />));
  const input = host.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "vo.getCode()");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true })));
  const legacyComposing = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  Object.defineProperty(legacyComposing, "keyCode", { value: 229 });
  await act(async () => input.dispatchEvent(legacyComposing));
  expect(mocks.evaluateConsole).not.toHaveBeenCalled();
  expect(input.value).toBe("vo.getCode()");

  await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
  expect(mocks.evaluateConsole).toHaveBeenCalledOnce();
  expect(mocks.evaluateConsole).toHaveBeenCalledWith("vo.getCode()");
  expect(input.value).toBe("");
});
