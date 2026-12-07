import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PaletteCtx, PaletteItem } from "./paletteSources";

const mocks = vi.hoisted(() => ({ build: vi.fn(), library: vi.fn(), body: vi.fn() }));
vi.mock("./paletteSources", () => ({ buildItems: mocks.build, libraryItem: (hit: { entry: string }) => ({ key: hit.entry, title: hit.entry.split("/").pop(), searchNames: [hit.entry.replace(/\.class$/, "").replace(/\//g, ".")], run() {} }) }));
vi.mock("./search", () => ({ searchProjectsStream: mocks.body, cancelSearch: vi.fn() }));
vi.mock("./libraryFiles", () => ({ searchLibraryFiles: mocks.library, cancelLibrarySearch: vi.fn() }));
vi.mock("./recentFiles", () => ({ getRecent: () => [] }));
vi.mock("./fileIndex", () => ({ getLinkedFileIndex: async () => ({ projects: [] }), fileEntriesFor: vi.fn() }));
import { startUnifiedPalette } from "./unifiedPalette";

const ctx: PaletteCtx = { root: "C:/w", activePath: null, openPaths: [], run: { file() {}, jdt() {} } };
const query = "nc.ui.uif2.NCAction";
const item = (title: string): PaletteItem => ({ key: title, title, run() {} });
const type = { ...item("NCAction"), searchNames: [query] };
const empty = { items: [], note: "" };
let stop: (() => void) | undefined;
beforeEach(() => {
  vi.useFakeTimers();
  mocks.build.mockReset().mockResolvedValue(empty);
  mocks.library.mockReset().mockResolvedValue({ items: [], building: false });
  mocks.body.mockReset().mockResolvedValue({ projects: [{ root: "C:/w", project: "w", outcome: { hits: [{ path: "Use.java", line: 1, column: 1, text: `import ${query};`, ranges: [] }] } }], errors: [], truncated: false });
});
afterEach(() => { stop?.(); vi.useRealTimers(); });

describe("综合面板 JAR 类导航", () => {
  it("成员索引就绪后自动补回方法结果，正文只扫描一次", async () => {
    let calls = 0;
    mocks.build.mockImplementation(async mode => mode === "sym" ? ++calls === 1
      ? { items: [], note: "工作区符号索引准备中", indexing: true }
      : { items: [item("save")], note: "", indexing: false } : empty);
    const publish = vi.fn(); stop = startUnifiedPalette("save", ctx, publish);
    await vi.advanceTimersByTimeAsync(1200);
    expect(publish.mock.lastCall?.[0].items.some((i: PaletteItem) => i.title === "save")).toBe(true);
    expect(publish.mock.lastCall?.[1]).toBe(false);
    expect(mocks.body).toHaveBeenCalledTimes(1); expect(calls).toBe(2);
  });
  it("完整类名的定义排在正文引用前", async () => {
    mocks.build.mockImplementation(async mode => mode === "type" ? { items: [type], note: "" } : empty);
    const publish = vi.fn(); stop = startUnifiedPalette(query, ctx, publish);
    await vi.advanceTimersByTimeAsync(200);
    expect(publish.mock.lastCall?.[0].items[0]).toMatchObject({ title: "NCAction", group: "类型与符号" });
  });
  it("首次目录未就绪后自动补回类型，不重扫工程正文", async () => {
    let calls = 0;
    mocks.build.mockImplementation(async mode => mode === "type" ? ++calls === 1 ? { items: [], note: "类目录准备中", indexing: true } : { items: [type], note: "", indexing: false } : empty);
    const publish = vi.fn(); stop = startUnifiedPalette(query, ctx, publish);
    await vi.advanceTimersByTimeAsync(200);
    expect(publish.mock.lastCall?.[1]).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(publish.mock.lastCall?.[0].items[0].title).toBe("NCAction");
    expect(publish.mock.lastCall?.[0].note).not.toContain("准备中");
    expect(publish.mock.lastCall?.[1]).toBe(false);
    expect(mocks.body).toHaveBeenCalledTimes(1);
  });
  it("关闭面板后不再补查", async () => {
    mocks.build.mockResolvedValue({ ...empty, indexing: true });
    const publish = vi.fn(); stop = startUnifiedPalette(query, ctx, publish);
    await vi.advanceTimersByTimeAsync(200); stop();
    const calls = mocks.build.mock.calls.length, updates = publish.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10000);
    expect(mocks.build).toHaveBeenCalledTimes(calls);
    expect(publish).toHaveBeenCalledTimes(updates);
  });
  it("依赖库名称目录也会自动补查，不依赖类型来源成功", async () => {
    let calls = 0;
    mocks.library.mockImplementation(async (_options, names) => !names ? { items: [], building: false } : ++calls === 1 ? { items: [], building: true } : { items: [{ entry: "nc/ui/uif2/NCAction.class" }], building: false });
    const publish = vi.fn(); stop = startUnifiedPalette(query, ctx, publish);
    await vi.advanceTimersByTimeAsync(1200);
    expect(publish.mock.lastCall?.[0].items[0].title).toBe("NCAction.class");
    expect(publish.mock.lastCall?.[0].note).not.toContain("准备中");
    expect(mocks.body).toHaveBeenCalledTimes(1);
  });
  it("完整类名精确项在同组前缀类之前，超时后部分结果仍能重试", async () => {
    mocks.build.mockImplementation(async mode => mode === "type" ? { items: [{ ...item("NCActionGroup"), searchNames: [query + "Group"] }, type], note: "目录准备中", indexing: true } : empty);
    const publish = vi.fn(); stop = startUnifiedPalette(query, ctx, publish);
    await vi.advanceTimersByTimeAsync(200000);
    expect(publish.mock.lastCall?.[0].items[0].title).toBe("NCAction");
    expect(publish.mock.lastCall?.[0].retryable).toBe(true);
    expect(publish.mock.lastCall?.[1]).toBe(false);
    expect(mocks.body).toHaveBeenCalledTimes(1);
  });
  it("JAR 类的精确名称不被九个模糊文件挤掉", async () => {
    mocks.build.mockImplementation(async mode => mode === "file" ? { items: Array.from({ length: 9 }, (_, i) => item(`NCActionHelper${i}.java`)), note: "" } : empty);
    mocks.library.mockImplementation(async (_options, names) => ({ items: names ? [{ entry: "nc/ui/uif2/NCAction.class" }] : [], building: false }));
    const publish = vi.fn(); stop = startUnifiedPalette(query, ctx, publish);
    await vi.advanceTimersByTimeAsync(200);
    expect(publish.mock.lastCall?.[0].items[0].title).toBe("NCAction.class");
  });
});
