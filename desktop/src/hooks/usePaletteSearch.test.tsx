// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PaletteCtx, PaletteResult } from "../lib/paletteSources";
import type { PaletteMode } from "../lib/keymap";
const deps = vi.hoisted(() => ({ build: vi.fn(), cancel: vi.fn() }));
vi.mock("../lib/paletteSources", () => ({ buildItems: deps.build }));
vi.mock("../lib/libraryFiles", () => ({ cancelLibrarySearch: deps.cancel }));
vi.mock("../lib/unifiedPalette", () => ({ startUnifiedPalette: vi.fn() }));
import { usePaletteSearch } from "./usePaletteSearch";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ctx: PaletteCtx = { root: "C:/w", activePath: null, openPaths: [], run: { file() {}, jdt() {} } };
const item = (key: string) => ({ key, title: key, run() {} });
let root: Root, container: HTMLDivElement;
let latest: ReturnType<typeof usePaletteSearch>;
function Probe({ query, mode = "type" }: { query: string; mode?: PaletteMode }) { latest = usePaletteSearch({ mode, query, ctx }); return null; }
const render = async (query = "nc.ui.uif2.NCAction") => { await act(async () => root.render(<Probe query={query} />)); };
const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
beforeEach(() => {
  vi.useFakeTimers(); deps.build.mockReset(); deps.cancel.mockReset();
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.useRealTimers(); });

it("类型首次无结果时自动补查，同查询无需重新输入", async () => {
  deps.build.mockResolvedValueOnce({ items: [], note: "准备中", indexing: true }).mockResolvedValue({ items: [item("NCAction")], note: "类型", indexing: false });
  await render(); await advance(200);
  expect(latest.loadState).toBe("loading");
  await advance(500);
  expect(latest.result.items[0].title).toBe("NCAction"); expect(latest.loadState).toBe("ready");
  expect(deps.build).toHaveBeenCalledTimes(2);
});
it("直接工作区成员模式在索引就绪后自动补回，无需重新输入", async () => {
  deps.build.mockResolvedValueOnce({ items: [], note: "准备中", indexing: true }).mockResolvedValue({ items: [item("save")], note: "方法与字段", indexing: false });
  await act(async () => root.render(<Probe query="save" mode="sym" />)); await advance(0);
  expect(latest.loadState).toBe("loading"); await advance(500);
  expect(latest.result.items[0].title).toBe("save"); expect(latest.loadState).toBe("ready");
});
it("补查保留可执行的现有结果和用户选中项", async () => {
  deps.build.mockResolvedValueOnce({ items: [item("A"), item("B")], note: "准备中", indexing: true }).mockResolvedValue({ items: [item("NCAction"), item("A"), item("B")], note: "类型" });
  await render(); await advance(200);
  expect(latest.canExecute).toBe(true); act(() => latest.setSel(1));
  await advance(500);
  expect(latest.result.items[latest.sel].title).toBe("B");
});
it("切换查询后迟到结果不能覆盖新类，也不能启动旧查询补查", async () => {
  let old!: (r: PaletteResult) => void;
  deps.build.mockReturnValueOnce(new Promise<PaletteResult>(r => { old = r; })).mockResolvedValue({ items: [item("New")], note: "类型" });
  await render(); await advance(200); await render("nc.New"); await advance(200);
  await act(async () => old({ items: [item("Old")], note: "准备中", indexing: true }));
  await advance(10000);
  expect(latest.result.items[0].title).toBe("New"); expect(deps.build).toHaveBeenCalledTimes(2);
});
it("索引长时间未就绪后提供手动重试，不永久自动请求", async () => {
  deps.build.mockResolvedValue({ items: [], note: "准备中", indexing: true });
  await render(); await advance(200000);
  expect(deps.build).toHaveBeenCalledTimes(30); expect(latest.loadState).toBe("error");
  expect(latest.result.note).toContain("请重试");
  deps.build.mockResolvedValue({ items: [item("NCAction")], note: "类型" });
  act(() => latest.retry()); await advance(200);
  expect(latest.result.items[0].title).toBe("NCAction");
});
