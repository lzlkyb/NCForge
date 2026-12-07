import { beforeEach, describe, expect, it, vi } from "vitest";

const lang = vi.hoisted(() => ({ ready: false, state: "stopped", request: vi.fn(), symbols: vi.fn() }));
const files = vi.hoisted(() => ({ list: [] as string[], peek: false }));
const search = vi.hoisted(() => ({ run: vi.fn(), batches: [] as { path: string; line: number; text: string; ranges: { start: number; end: number }[] }[][] }));
const types = vi.hoisted(() => ({ search: vi.fn(), symbols: vi.fn() }));
const library = vi.hoisted(() => ({ search: vi.fn() }));
vi.mock("./libraryFiles", async orig => ({ ...await orig<typeof import("./libraryFiles")>(), searchLibraryFiles: library.search }));

// lang / symbols 会间接拉起 Monaco，这里只验证「每种模式怎么选数据源」
vi.mock("./lang", () => ({
  langReady: () => lang.ready,
  langRequest: lang.request,
  flushDoc: vi.fn(),
  getLangView: () => ({ state: lang.state }),
}));
vi.mock("./symbols", async (orig) => ({ ...(await orig<typeof import("./symbols")>()), fetchSymbols: lang.symbols }));
vi.mock("./typeSearch", () => ({
  searchTypes: types.search,
  searchSymbols: types.symbols,
  jarTypeUri: (h: { jar: string; name: string }) => {
    const name = h.jar.split(/[\\/]/).pop() ?? h.jar;
    return `jdt://contents/${encodeURIComponent(name)}/${h.name.replace(/\./g, "/")}.class?=ncforge-decompile`;
  },
}));
vi.mock("./fileIndex", async () => {
  const { toEntry } = await vi.importActual<typeof import("./fileIndex")>("./fileIndex");
  return {
    getFileIndex: async (root: string) => files.list.map((f) => toEntry(root, f)),
    // 同名清单的「同步看一眼」：测试里按需给出，默认没有
    peekFileIndex: (root: string) => (files.peek ? files.list.map((f) => toEntry(root, f)) : null),
  };
});
vi.mock("./recentFiles", () => ({ getRecent: () => ["C:\\w\\gl\\B.java"] }));
vi.mock("./search", () => ({
  searchWorkspace: search.run,
  // 流式：先把预设的批次喂给 onBatch，再返回同一次「完整结果」
  searchWorkspaceStream: (opts: unknown, onBatch: (hits: unknown[]) => void, source: unknown) => {
    for (const batch of search.batches) onBatch(batch);
    return search.run(opts, false, source);
  },
}));

import { registerCommands } from "./commandRegistry";
import { buildItems, type PaletteCtx } from "./paletteSources";
import type { FlatSymbol } from "./symbols";

const run = { file: vi.fn(), jdt: vi.fn() };
const ctx = (over: Partial<PaletteCtx> = {}): PaletteCtx => ({ root: "C:\\w", activePath: "C:\\w\\gl\\A.java", openPaths: ["C:\\w\\gl\\A.java"], run, ...over });
const localSymbol = (name: string, kind: number): FlatSymbol => ({ name, kind, container: "A", line: 7, column: 4, startLine: 7, endLine: 8, depth: 1 });

describe("符号模式的本地结构", () => {
  it.each([false, true])("工作区成员的冷索引状态透传，已有部分结果=%s", async partial => {
    const hit = { name: "save", file: "A.java", line: 7, column: 4, kind: 6, container: "A", module: "demo" };
    types.symbols.mockResolvedValue({ items: partial ? [hit] : [], indexing: true, total: 1, elapsedMs: 1 });
    const result = await buildItems("sym", "save", ctx());
    expect(result.indexing).toBe(true); expect(result.items).toHaveLength(partial ? 1 : 0);
  });
  it.each([[], null])("语言服务兜底也保留本地索引待补状态，结果=%s", async items => {
    lang.ready = true;
    types.symbols.mockResolvedValue({ items: [], indexing: true, total: 0, elapsedMs: 1 });
    lang.request.mockResolvedValue(items);
    expect((await buildItems("sym", "save", ctx())).indexing).toBe(true);
  });
  it("代码智能未就绪时使用当前编辑模型，方法筛选与定位保留", async () => {
    const result = await buildItems("symbol", "", ctx({ documentSymbols: [localSymbol("A", 5), localSymbol("editedMethod", 6)], methodsOnly: true }));
    expect(result.items.map(item => item.title)).toEqual(["editedMethod"]);
    result.items[0].run(); expect(run.file).toHaveBeenCalledWith("C:\\w\\gl\\A.java", 7, 4);
    expect(lang.symbols).not.toHaveBeenCalled();
  });
  it("NC 声明支持端点和节点，方法筛选不抹掉声明", async () => {
    const result = await buildItems("symbol", "", ctx({ activePath: "C:/w/demo.rest", documentSymbols: [localSymbol("save", 201), localSymbol("detail", 203)], methodsOnly: true }));
    expect(result.items).toHaveLength(2); expect(result.items[0].kind).toBe("端点");
    expect(lang.symbols).not.toHaveBeenCalled();
  });
});

beforeEach(() => {
  library.search.mockReset().mockResolvedValue({ items: [], building: false, truncated: false });
  lang.ready = false;
  lang.state = "stopped";
  lang.request.mockReset();
  types.search.mockReset();
  types.symbols.mockReset();
  // 默认没有后端（单测环境没有 Tauri）：各用例若要验证本地索引再覆盖
  types.search.mockRejectedValue(new Error("没有后端"));
  types.symbols.mockRejectedValue(new Error("没有后端"));
  search.batches = [];
  lang.symbols.mockReset();
  search.run.mockReset();
  run.file.mockReset();
  run.jdt.mockReset();
  files.list = ["gl/A.java", "gl/B.java", "gl/VoucherBO.java", "gl/voucher.xml"];
  files.peek = false;
});

describe("文件模式", () => {
  it("库文件与散类显示完整来源并走只读打开管道", async () => {
    library.search.mockResolvedValue({ items: [{ source: "D:/NC/modules/pp/hyext/classes", entry: "nc/ui/Demo.class", archive: false, class: true, line: 1, text: "", ranges: [] }], building: false });
    const result = await buildItems("file", "nc.ui.Demo", ctx());
    expect(result.items).toHaveLength(1); expect(result.items[0].detail).toContain("hyext/classes/nc/ui/Demo.class");
    result.items[0].run(); expect(run.jdt).toHaveBeenCalledWith(expect.stringContaining("nc-library://files/"), 1, 1);
    expect(run.file).not.toHaveBeenCalled();
    const jump = await buildItems("file", ":12:4", ctx({ activePath: result.items[0].key }));
    jump.items[0].run(); expect(run.jdt).toHaveBeenLastCalledWith(result.items[0].key, 12, 4);
  });
  it("粘贴完整 Java 类名只打开对应包下的源码", async () => {
    const query = "nc.ui.pp.m28.editor.card.afteredit.CardBodyAfterEditEventHandler";
    const target = "purp/src/client/nc/ui/pp/m28/editor/card/afteredit/CardBodyAfterEditEventHandler.java";
    files.list = [target, "pu/src/client/nc/ui/pu/m25/editor/card/afteredit/CardBodyAfterEditEventHandler.java"];
    const result = await buildItems("file", query, ctx());
    expect(result.items).toHaveLength(1);
    result.items[0].run();
    expect(run.file).toHaveBeenCalledWith(`C:\\w\\${target.replace(/\//g, "\\")}`);
  });

  it("空查询：显示最近打开的，且不含当前标签", async () => {
    const r = await buildItems("file", "", ctx());
    expect(r.items.map((i) => i.title)).toEqual(["B.java"]);
    expect(r.note).toBe("最近打开");
  });

  it("有查询：模糊匹配，已打开的文件标「已打开」，回车打开对应路径", async () => {
    const r = await buildItems("file", "a.j", ctx());
    const a = r.items.find((i) => i.title === "A.java")!;
    expect(a.badge).toBe("已打开");
    a.run();
    expect(run.file).toHaveBeenCalledWith("C:\\w\\gl\\A.java");
  });

  it("没有工程：给提示不抛错", async () => {
    expect((await buildItems("file", "x", ctx({ root: null }))).note).toBe("尚未打开工程");
  });
});

describe("类型模式", () => {
  it("NCAction 完整类名保留精确匹配信息，目录等待状态不会被空结果覆盖", async () => {
    types.search.mockResolvedValueOnce({ workspace: [], jars: [], jarsPending: true, indexing: false, elapsedMs: 1 });
    const pending = await buildItems("type", "nc.ui.uif2.NCAction", ctx({ skipLibraryNames: true }));
    expect(pending.indexing).toBe(true);
    expect(pending.note).toContain("准备中");
    types.search.mockResolvedValueOnce({ workspace: [], jars: [{ name: "nc.ui.uif2.NCAction", simple: "NCAction", package: "nc.ui.uif2", kind: 5, file: "", module: "", jar: "D:/NC/uif2.jar", line: 1, column: 1 }], jarsPending: false, indexing: false, elapsedMs: 1 });
    const ready = await buildItems("type", "nc.ui.uif2.NCAction", ctx({ skipLibraryNames: true }));
    expect(ready.indexing).toBe(false);
    expect(ready.items[0].searchNames).toContain("nc.ui.uif2.NCAction");
  });
  it("完整类名传给本地类型索引，结果标题只高亮类名", async () => {
    const query = "nc.ui.pp.m28.editor.card.afteredit.CardBodyAfterEditEventHandler";
    const simple = "CardBodyAfterEditEventHandler";
    types.search.mockResolvedValue({ workspace: [{ name: query, simple, package: "nc.ui.pp.m28.editor.card.afteredit", kind: 5, file: "C:/w/purp/Handler.java", module: "purp", jar: "", line: 20, column: 14 }], jars: [], indexing: false, jarsPending: false, elapsedMs: 1 });
    const result = await buildItems("type", query, ctx());
    expect(types.search).toHaveBeenCalledWith(query, 50);
    expect(result.items[0].ranges).toEqual([[0, simple.length]]);
    result.items[0].run();
    expect(run.file).toHaveBeenCalledWith("C:/w/purp/Handler.java", 20, 14);
    expect(lang.request).not.toHaveBeenCalled();
  });

  it("类索引未就绪时完整类名仍能按包路径精准定位", async () => {
    const query = "nc.ui.pp.m28.editor.card.afteredit.CardBodyAfterEditEventHandler";
    const target = "purp/src/client/nc/ui/pp/m28/editor/card/afteredit/CardBodyAfterEditEventHandler.java";
    files.list = [target, "pu/src/client/nc/ui/pu/m25/editor/card/afteredit/CardBodyAfterEditEventHandler.java"];
    types.search.mockResolvedValue({ workspace: [], jars: [], jarsPending: true, indexing: true, elapsedMs: 1 });
    const result = await buildItems("type", query, ctx());
    expect(result.items.map(item => item.title)).toEqual(["CardBodyAfterEditEventHandler"]);
    expect(result.items[0].ranges).toEqual([[0, "CardBodyAfterEditEventHandler".length]]);
    result.items[0].run();
    expect(run.file).toHaveBeenCalledWith(`C:\\w\\${target.replace(/\//g, "\\")}`);
  });

  it("语言服务兜底在截断前按包名筛选，避免同名类挤掉目标", async () => {
    lang.ready = true;
    const simple = "CardBodyAfterEditEventHandler";
    const pkg = "nc.ui.pp.m28.editor.card.afteredit";
    const at = { start: { line: 12, character: 7 } };
    const symbols = Array.from({ length: 60 }, (_, i) => ({ name: simple, kind: 5, containerName: `nc.other.p${i}`, location: { uri: `file:///C:/w/other/p${i}/${simple}.java`, range: at } }));
    lang.request.mockResolvedValue([...symbols, { name: simple, kind: 5, containerName: pkg, location: { uri: `file:///C:/w/purp/${simple}.java`, range: at } }]);
    const result = await buildItems("type", `${pkg}.${simple}`, ctx());
    expect(result.items.map(item => item.detail)).toEqual([pkg]);
    expect(lang.request).toHaveBeenCalledWith("workspace/symbol", null, { query: simple }, 4_000);
    result.items[0].run();
    expect(run.file).toHaveBeenCalledWith(`C:\\w\\purp\\${simple}.java`, 13, 8);
  });

  it("代码智能未就绪：退回工作区 .java 文件名，标题去掉扩展名", async () => {
    const r = await buildItems("type", "vbo", ctx());
    expect(r.items.map((i) => i.title)).toEqual(["VoucherBO"]);
    expect(r.note).toContain("未就绪");
    expect(lang.request).not.toHaveBeenCalled();
  });

  it("代码智能就绪：用 workspace/symbol，只留类 / 接口 / 枚举，jdt:// 标 jar 并走 jdt 打开", async () => {
    lang.ready = true;
    lang.request.mockResolvedValue([
      { name: "IVoucher", kind: 11, containerName: "nc.itf", location: { uri: "file:///C:/w/gl/IVoucher.java", range: { start: { line: 4, character: 7 } } } },
      { name: "IVoucherConst", kind: 11, containerName: "nc.vo", location: { uri: "jdt://contents/a.jar/nc.vo/IVoucherConst.class", range: { start: { line: 0, character: 0 } } } },
      { name: "save", kind: 6, location: { uri: "file:///C:/w/gl/IVoucher.java", range: { start: { line: 9, character: 2 } } } },
    ]);
    const r = await buildItems("type", "IVouch", ctx());
    expect(r.items.map((i) => i.title)).toEqual(["IVoucher", "IVoucherConst"]);
    expect(r.items[1].badge).toBe("依赖");
    r.items[0].run();
    expect(run.file).toHaveBeenCalledWith("C:\\w\\gl\\IVoucher.java", 5, 8);
    r.items[1].run();
    expect(run.jdt).toHaveBeenCalledWith("jdt://contents/a.jar/nc.vo/IVoucherConst.class", 1, 1);
  });

  it("类目录里的副本标「已编译」，不与 jar 混为一谈", async () => {
    lang.ready = true;
    lang.request.mockResolvedValue([
      {
        name: "BaseDaoUtils",
        kind: 5,
        containerName: "nc.itf.ia",
        location: {
          uri: "jdt://contents/C%3A/work/aier/newar/out/baseapp/nc.itf.ia/BaseDaoUtils.class",
          range: { start: { line: 0, character: 0 } },
        },
      },
    ]);
    const r = await buildItems("type", "BaseDao", ctx());
    expect(r.items[0].badge).toBe("已编译");
  });

  it("同一个类只留一份：源码优先，副本折成一句说明", async () => {
    lang.ready = true;
    const at = { start: { line: 0, character: 0 } };
    lang.request.mockResolvedValue([
      { name: "BaseDaoUtils", kind: 5, containerName: "nc.itf.ia", location: { uri: "jdt://contents/C%3A/work/aier/newar/out/baseapp/nc.itf.ia/BaseDaoUtils.class", range: at } },
      { name: "BaseDaoUtils", kind: 5, containerName: "nc.itf.ia", location: { uri: "jdt://contents/a.jar/nc.itf.ia/BaseDaoUtils.class", range: at } },
      { name: "BaseDaoUtils", kind: 5, containerName: "nc.itf.ia", location: { uri: "file:///C:/w/gl/nc/itf/ia/BaseDaoUtils.java", range: { start: { line: 3, character: 6 } } } },
    ]);
    const r = await buildItems("type", "BaseDao", ctx());
    expect(r.items).toHaveLength(1);
    expect(r.items[0].badge).toBeUndefined();
    expect(r.items[0].detail).toContain("另有");
    r.items[0].run();
    expect(run.file).toHaveBeenCalledWith("C:\\w\\gl\\nc\\itf\\ia\\BaseDaoUtils.java", 4, 7);
  });

  it("索引中：先给文件名结果并说明不全，不等语言服务", async () => {
    lang.state = "indexing";
    const r = await buildItems("type", "vbo", ctx());
    expect(r.items.map((i) => i.title)).toEqual(["VoucherBO"]);
    expect(r.note).toContain("索引中");
    expect(r.note).toContain("可能不全");
    expect(lang.request).not.toHaveBeenCalled();
  });

  it("本地索引优先：工作区源码与依赖 jar 分组，不碰语言服务", async () => {
    types.search.mockResolvedValue({
      workspace: [
        {
          name: "nc.itf.ia.BaseDaoUtils",
          simple: "BaseDaoUtils",
          package: "nc.itf.ia",
          kind: 11,
          file: "C:\\w\\baseapp\\src\\x\\BaseDaoUtils.java",
          module: "baseapp",
          jar: "",
          line: 7,
          column: 18,
        },
      ],
      jars: [
        {
          name: "nc.vo.Foo",
          simple: "Foo",
          package: "nc.vo",
          kind: 5,
          file: "",
          module: "",
          jar: "D:\\ncc\\lib\\a.jar",
          line: 1,
          column: 1,
        },
      ],
      jarsPending: true,
      elapsedMs: 8,
    });
    const r = await buildItems("type", "BaseDao", ctx());
    expect(r.items.map((i) => i.title)).toEqual(["BaseDaoUtils", "Foo"]);
    expect(r.items[0].badge).toBe("工作区");
    expect(r.items[1].badge).toBe("依赖");
    expect(r.note).toContain("依赖 jar 目录准备中");
    expect(r.note).toContain("8ms");
    r.items[0].run();
    expect(run.file).toHaveBeenCalledWith("C:\\w\\baseapp\\src\\x\\BaseDaoUtils.java", 7, 18);
    r.items[1].run();
    expect(run.jdt).toHaveBeenCalledWith(expect.stringContaining("?=ncforge-decompile"), 1, 1);
    expect(lang.request).not.toHaveBeenCalled();
  });

  it("空查询只给提示，不发请求", async () => {
    lang.ready = true;
    expect((await buildItems("type", "", ctx())).items).toEqual([]);
    expect(lang.request).not.toHaveBeenCalled();
  });
});

describe("符号模式", () => {
  it("不支持的文件 / 未就绪都给原因", async () => {
    expect((await buildItems("symbol", "", ctx({ activePath: "C:\\w\\a.txt" }))).note).toContain("Java");
    expect((await buildItems("symbol", "", ctx())).note).toContain("未就绪");
  });

  it("XML 族（含长尾 bmf）也进符号模式，标签按声明类型", async () => {
    const r = await buildItems("symbol", "", ctx({ activePath: "C:\\w\\a.bmf", documentSymbols: [localSymbol("beans", 203), localSymbol("svc", 202)] }));
    expect(r.items.map((i) => i.title)).toEqual(["beans", "svc"]);
    expect(r.items.map((i) => i.kind)).toEqual(["节点", "组件"]);
    expect(lang.symbols).not.toHaveBeenCalled();
  });

  it("列出当前文件的符号并按查询过滤，回车跳到该行", async () => {
    lang.ready = true;
    lang.symbols.mockResolvedValue([
      { name: "save", kind: 6, container: "A", line: 5, column: 10, startLine: 5, endLine: 9, depth: 1 },
      { name: "load", kind: 6, container: "A", line: 12, column: 10, startLine: 12, endLine: 15, depth: 1 },
    ]);
    const r = await buildItems("symbol", "sav", ctx());
    expect(r.items.map((i) => i.title)).toEqual(["save"]);
    r.items[0].run();
    expect(run.file).toHaveBeenCalledWith("C:\\w\\gl\\A.java", 5, 10);
  });
});

describe("工作区符号模式（方法 / 字段级）", () => {
  const sym = (name: string, kind: number, container?: string, uri = "file:///C%3A/w/gl/A.java") => ({
    name,
    kind,
    containerName: container,
    location: { uri, range: { start: { line: 4, character: 8 } } },
  });

  it("空查询与未就绪都给提示，不打语言服务", async () => {
    expect((await buildItems("sym", "", ctx())).note).toContain("方法名");
    expect((await buildItems("sym", "save", ctx())).note).toContain("未就绪");
    expect(lang.request).not.toHaveBeenCalled();
  });

  it("只留方法与字段（类 / 接口那些交给「类型」模式）", async () => {
    lang.ready = true;
    lang.request.mockResolvedValue([
      sym("save", 6, "A"),
      sym("count", 8, "A"),
      sym("VoucherBO", 5, ""),
      sym("A", 23, ""),
    ]);
    const r = await buildItems("sym", "s", ctx());
    expect(r.items.map((i) => i.title)).toEqual(["save", "count"]);
    expect(r.items[0].kind).toBe("M");
    expect(r.items[0].detail).toBe("A");
  });

  it("请求的是 workspace/symbol，回车跳到命中位置（行号 1 基）", async () => {
    lang.ready = true;
    lang.request.mockResolvedValue([sym("save", 6)]);
    const r = await buildItems("sym", "save", ctx());
    expect(lang.request.mock.calls[0][0]).toBe("workspace/symbol");
    r.items[0].run();
    expect(run.file).toHaveBeenCalledWith("C:\\w\\gl\\A.java", 5, 9);
  });

  it("本地索引有命中就直接给结果，不惊动语言服务", async () => {
    lang.ready = true;
    types.symbols.mockResolvedValue({
      items: [{ name: "saveBo", container: "BillVO", kind: 6, file: "C:\\w\\gl\\BillVO.java", module: "gl", line: 12, column: 18 }],
      total: 4321,
      elapsedMs: 3,
    });
    const r = await buildItems("sym", "saveBo", ctx());
    expect(lang.request).not.toHaveBeenCalled();
    expect(r.items).toHaveLength(1);
    expect(r.items[0].title).toBe("saveBo");
    expect(r.items[0].kind).toBe("M");
    expect(r.items[0].detail).toBe("BillVO · gl");
    expect(r.note).toContain("3ms");
    expect(r.note).toContain("4321");
    r.items[0].run();
    expect(run.file).toHaveBeenCalledWith("C:\\w\\gl\\BillVO.java", 12, 18);
  });

  it("jar 里的符号标记为依赖并走 jdt 打开", async () => {
    lang.ready = true;
    lang.request.mockResolvedValue([sym("getStatus", 6, "BillVO", "jdt://contents/x.jar/BillVO/getStatus.class")]);
    const r = await buildItems("sym", "status", ctx());
    expect(r.items[0].badge).toBe("依赖");
    r.items[0].run();
    expect(run.jdt).toHaveBeenCalled();
    expect(run.file).not.toHaveBeenCalled();
  });
});

describe("命令模式", () => {
  it("只列出已登记且 enabled 的命令，模糊过滤", async () => {
    const hit = vi.fn();
    const off = registerCommands([
      { id: "a", title: "编译当前模块", hint: "F9", run: hit },
      { id: "b", title: "取消编译", run: () => {}, enabled: () => false },
    ]);
    const r = await buildItems("cmd", "编译", ctx());
    expect(r.items.map((i) => i.title)).toEqual(["编译当前模块"]);
    expect(r.items[0].hint).toBe("F9");
    r.items[0].run();
    expect(hit).toHaveBeenCalled();
    off();
    expect((await buildItems("cmd", "编译", ctx())).items).toEqual([]);
  });

  it("拼音首字母能命中中文命令，高亮区间映射回标题", async () => {
    const off = registerCommands([{ id: "py", title: "编译当前模块", run: () => {} }]);
    const r = await buildItems("cmd", "bydq", ctx());
    expect(r.items.map((i) => i.title)).toEqual(["编译当前模块"]);
    expect(r.items[0].ranges).toEqual([[0, 4]]);
    off();
  });
});

describe("转到任意位置：内容与行号", () => {
  it("工程内容查询交给完整搜索模式，导航源不再另起扫描", async () => {
    expect((await buildItems("search", "saveBo", ctx())).items).toEqual([]);
    expect(search.run).not.toHaveBeenCalled();
  });

  it(":行号 跳到当前文件的指定位置；带列号时按列落点", async () => {
    const r = await buildItems("file", ":42:7", ctx());
    expect(r.items).toHaveLength(1);
    expect(r.items[0].title).toContain("42");
    r.items[0].run();
    expect(run.file).toHaveBeenCalledWith("C:\\w\\gl\\A.java", 42, 7);
  });

  it(":行号 对 jar 内的类走 jdt", async () => {
    const uri = "jdt://contents/a.jar/nc.vo/A.class";
    const r = await buildItems("file", ":9", ctx({ activePath: uri }));
    r.items[0].run();
    expect(run.jdt).toHaveBeenCalledWith(uri, 9, 1);
  });

  it(":行号 解析不了 / 没有打开文件时只给提示", async () => {
    expect((await buildItems("file", ":abc", ctx())).items).toEqual([]);
    expect((await buildItems("file", ":12", ctx({ activePath: null }))).note).toContain("先打开");
  });
});
