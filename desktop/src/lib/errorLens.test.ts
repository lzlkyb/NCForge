// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { attachErrorLens } from "./errorLens";
import { setCodeDiags, type CodeDiag } from "./diagStore";
import { DEFAULT_PREFS, setEditorPrefs } from "./editorPrefs";

vi.mock("./monacoSetup", () => ({
  monaco: { Range: class { startLineNumber: number; constructor(line: number) { this.startLineNumber = line; } } },
}));
vi.mock("./editorStore", () => ({ pathOfModel: (model: { path: string }) => model.path }));
afterEach(() => { setCodeDiags([]); setEditorPrefs(DEFAULT_PREFS); vi.useRealTimers(); });

const diag = (line: number, message = "unused"): CodeDiag =>
  ({ path: "C:\\w\\A.java", line, column: 1, severity: "warning", message });

function fakeEditor(view: { start: number; end: number } = { start: 1, end: 40 }) {
  const collection = { set: vi.fn(), clear: vi.fn() };
  const model = { path: "C:\\w\\A.java" };
  let scroll: (() => void) | undefined;
  let layout: (() => void) | undefined;
  const editor = {
    getModel: () => model,
    createDecorationsCollection: vi.fn(() => collection),
    onDidChangeModel: vi.fn(() => ({ dispose: vi.fn() })),
    getVisibleRanges: () => [{ startLineNumber: view.start, endLineNumber: view.end }],
    onDidScrollChange: (fn: () => void) => { scroll = fn; return { dispose: vi.fn() }; },
    onDidLayoutChange: (fn: () => void) => { layout = fn; return { dispose: vi.fn() }; },
  };
  const renderedLines = () => {
    const calls = collection.set.mock.calls;
    const list = calls[calls.length - 1]?.[0] ?? [];
    return list.map((d: { range: { startLineNumber: number } }) => d.range.startLineNumber);
  };
  return { editor, collection, renderedLines, scroll: () => scroll?.(), layout: () => layout?.() };
}

it("unrelated diagnostics do not rebuild current editor decorations, but own changes and preferences do", () => {
  setEditorPrefs({ errorLens: true });
  setCodeDiags([diag(1)]);
  const { editor, collection } = fakeEditor();
  const stop = attachErrorLens(editor as unknown as Parameters<typeof attachErrorLens>[0]);
  try {
    expect(collection.set).toHaveBeenCalledOnce();
    setCodeDiags([diag(1), { ...diag(1), path: "C:\\w\\B.java" }]);
    expect(collection.set).toHaveBeenCalledOnce(); expect(collection.clear).not.toHaveBeenCalled();
    setCodeDiags([diag(1, "different")]);
    // 同一个 model 上只换内容，复用集合（每次新建集合会闪）
    expect(collection.set).toHaveBeenCalledTimes(2);
    expect(collection.clear).not.toHaveBeenCalled();
    setEditorPrefs({ errorLens: false });
    expect(collection.clear).toHaveBeenCalledOnce();
  } finally { stop(); }
});

it("只画视口上下各一屏内的诊断，视口外的行不占 300 条的额度", () => {
  setEditorPrefs({ errorLens: true });
  // 视口 400–440（41 行）⇒ 窗口 359–481：第 1 行和第 470 行里只有后者该出现
  setCodeDiags([diag(1), diag(470)]);
  const { editor, renderedLines } = fakeEditor({ start: 400, end: 440 });
  const stop = attachErrorLens(editor as unknown as Parameters<typeof attachErrorLens>[0]);
  try {
    expect(renderedLines()).toEqual([470]);
  } finally { stop(); }
});

it("滚动后节流重算，且不新建装饰集合", () => {
  vi.useFakeTimers();
  setEditorPrefs({ errorLens: true });
  setCodeDiags([diag(1), diag(500)]);
  const view = { start: 1, end: 40 };
  const { editor, renderedLines, scroll } = fakeEditor(view);
  const stop = attachErrorLens(editor as unknown as Parameters<typeof attachErrorLens>[0]);
  try {
    expect(renderedLines()).toEqual([1]);
    view.start = 480; view.end = 520;
    scroll();
    expect(renderedLines()).toEqual([1]);   // 滚动回调里不重算，等节流
    vi.advanceTimersByTime(120);
    expect(renderedLines()).toEqual([500]);
    expect(editor.createDecorationsCollection).toHaveBeenCalledOnce();
  } finally { stop(); }
});
