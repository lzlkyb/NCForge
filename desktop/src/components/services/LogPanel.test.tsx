// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RefObject } from "react";

const mocks = vi.hoisted(() => {
  const set = vi.fn();
  return {
    set,
    store: { set },
    form: { level: "all" as const, keyword: "", query: "", expanded: new Set<number>(), follow: true, seen: null, wrap: false, fontSize: 12, scrollTop: 0, findOpen: false, filterOpen: false },
  };
});
vi.mock("../../lib/logPanelStore", () => ({
  getLogPanelStore: () => mocks.store,
  useLogPanelForm: () => mocks.form,
}));
vi.mock("../../hooks/useServerLog", () => ({ useServerLog: () => ({ lines: [], newestId: 0, historical: false, fileId: null, reset: vi.fn(), retry: vi.fn(), showLatest: vi.fn() }) }));
vi.mock("../../hooks/useServiceLogVirtual", () => ({ useServiceLogVirtual: () => ({ jumpTo: vi.fn(), height: 0, start: 0, end: 0, offsets: [], rowRef: { current: new Map() }, onScroll: vi.fn() }) }));
vi.mock("../../hooks/useServiceLogActions", () => ({ useServiceLogActions: () => ({}) }));
vi.mock("../../hooks/useScrollFrame", () => ({ useScrollIdle: () => ({ schedule: vi.fn() }) }));
vi.mock("./ServiceLogToolbar", () => ({
  ServiceLogToolbar: ({ form, findRef, findButtonRef }: {
    form: typeof mocks.form;
    findRef: RefObject<HTMLInputElement>;
    findButtonRef: RefObject<HTMLButtonElement>;
  }) => <>
    <button ref={findButtonRef}>查找</button>
    {form.findOpen && <input ref={findRef} aria-label="查找日志" />}
  </>,
}));
vi.mock("./ServiceLogFooter", () => ({ ServiceLogFooter: () => null }));
vi.mock("./ServiceLogDetails", () => ({ ServiceLogDetails: () => null }));
vi.mock("../ui/TaskFeedback", () => ({ TaskFeedback: () => null }));
import { LogPanel } from "./LogPanel";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement;
const draw = () => root.render(<LogPanel active generation={0} appHidden={false} logPath="test.log" logSize={0} onReveal={() => {}} onCleared={() => {}} />);
const frame = () => act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
beforeEach(() => {
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  mocks.form = { level: "all", keyword: "", query: "", expanded: new Set<number>(), follow: true, seen: null, wrap: false, fontSize: 12, scrollTop: 0, findOpen: false, filterOpen: false };
  act(() => draw());
  mocks.set.mockClear();
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
const find = (target: EventTarget) => {
  const event = new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true });
  act(() => { target.dispatchEvent(event); });
  return event;
};
it("普通正文 Ctrl+F 打开日志查找并聚焦输入框", () => {
  const event = find(host);
  expect(event.defaultPrevented).toBe(true);
  expect(mocks.set).toHaveBeenCalledWith({ findOpen: true });
});
it("Escape 关闭日志查找后把焦点还给触发按钮", async () => {
  find(host);
  mocks.form = { ...mocks.form, findOpen: true };
  act(() => draw());
  await frame();
  const input = host.querySelector<HTMLInputElement>('input[aria-label="查找日志"]')!;
  expect(document.activeElement).toBe(input);

  const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  await act(async () => {
    input.dispatchEvent(escape);
    mocks.form = { ...mocks.form, query: "", findOpen: false };
    draw();
    await frame();
  });

  expect(escape.defaultPrevented).toBe(true);
  expect(mocks.set).toHaveBeenCalledWith({ query: "", findOpen: false });
  expect(host.querySelector('input[aria-label="查找日志"]')).toBeNull();
  expect(document.activeElement).toBe(host.querySelector("button"));
});
it.each(["input", "textarea"])("不劫持 %s 内的 Ctrl+F", (tag) => {
  const field = document.createElement(tag); host.append(field); field.focus();
  const event = find(field);
  expect(event.defaultPrevented).toBe(false);
  expect(mocks.set).not.toHaveBeenCalled();
});
it("不劫持 contenteditable 内的 Ctrl+F", () => {
  const field = document.createElement("div"); field.setAttribute("contenteditable", "true"); host.append(field); field.focus();
  expect(find(field).defaultPrevented).toBe(false);
  expect(mocks.set).not.toHaveBeenCalled();
});
it("Monaco 自己处理查找，模态对话框打开时不拦截", () => {
  const editor = document.createElement("div"); editor.className = "monaco-editor";
  const input = document.createElement("textarea"); editor.append(input); host.append(editor);
  expect(find(input).defaultPrevented).toBe(false);
  const dialog = document.createElement("div"); dialog.setAttribute("role", "dialog"); dialog.setAttribute("aria-modal", "true"); document.body.append(dialog);
  expect(find(host).defaultPrevented).toBe(false);
  expect(mocks.set).not.toHaveBeenCalled(); dialog.remove();
});
