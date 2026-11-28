// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ set: vi.fn() }));
vi.mock("../../lib/logPanelStore", () => ({
  getLogPanelStore: () => ({ set: mocks.set }),
  useLogPanelForm: () => ({ level: "all", keyword: "", query: "", expanded: new Set(), follow: true, seen: null, wrap: false, fontSize: 12, scrollTop: 0, findOpen: false }),
}));
vi.mock("../../hooks/useServerLog", () => ({ useServerLog: () => ({ lines: [], newestId: 0, historical: false, fileId: null, reset: vi.fn(), retry: vi.fn(), showLatest: vi.fn() }) }));
vi.mock("../../hooks/useServiceLogVirtual", () => ({ useServiceLogVirtual: () => ({ jumpTo: vi.fn(), height: 0, start: 0, end: 0, offsets: [], rowRef: { current: new Map() }, onScroll: vi.fn() }) }));
vi.mock("../../hooks/useServiceLogActions", () => ({ useServiceLogActions: () => ({}) }));
vi.mock("../../hooks/useScrollFrame", () => ({ useScrollIdle: () => ({ schedule: vi.fn() }) }));
vi.mock("./ServiceLogToolbar", () => ({ ServiceLogToolbar: () => null }));
vi.mock("./ServiceLogFooter", () => ({ ServiceLogFooter: () => null }));
vi.mock("./ServiceLogDetails", () => ({ ServiceLogDetails: () => null }));
vi.mock("../ui/TaskFeedback", () => ({ TaskFeedback: () => null }));
import { LogPanel } from "./LogPanel";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  act(() => root.render(<LogPanel active generation={0} appHidden={false} logPath="test.log" logSize={0} onReveal={() => {}} onCleared={() => {}} />));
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
