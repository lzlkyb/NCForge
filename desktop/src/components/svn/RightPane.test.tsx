// @vitest-environment jsdom
/**
 * 右栏失败态的重试。
 *
 * 之前 diff 拉失败只剩一句错误文案：用户只能去顶栏点「刷新」，把整份改动清单
 * 重扫一遍。这里盯住「重试按钮真的再打一次 svn diff」——别让按钮只换了个文案。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ diff: vi.fn(), blame: vi.fn(), read: vi.fn(), open: vi.fn(), editor: vi.fn(), dispose: vi.fn() }));

vi.mock("../../lib/tauri", () => ({ invoke: vi.fn(), invokeOrToast: mocks.open }));
vi.mock("../../lib/workspace", async importOriginal => ({ ...await importOriginal<typeof import("../../lib/workspace")>(), readFilePreview: mocks.read }));
vi.mock("../../lib/monacoSetup", () => ({ initMonaco: () => ({ editor: { create: mocks.editor } }) }));
vi.mock("../../lib/svnHistory", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/svnHistory")>();
  return { ...actual, svnBlameSnapshot: mocks.blame };
});
vi.mock("../../lib/svn", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/svn")>();
  return { ...actual, svnDiff: mocks.diff, svnBlame: mocks.blame };
});
// 出错分支不渲染这些面板；挡掉 Monaco 的加载只为让测试跑得动
vi.mock("./DiffPane", () => ({ DiffPane: () => null }));
vi.mock("./HistoryView", () => ({ HistoryView: () => null }));
vi.mock("./ConflictPane", () => ({ ConflictPane: () => null }));

import { RightPane } from "./RightPane";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FILE = {
  root: "D:/work/newar",
  path: "D:\\work\\newar\\modules\\a\\src\\A.java",
  rel: "a/src/A.java",
  module: "a",
  letter: "M" as const,
  status: "modified",
  revision: 12,
  isDir: false,
  ignored: false,
};

const flush = async (times = 4) => {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
};

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeEach(() => {
  mocks.diff.mockReset();
  mocks.blame.mockReset();
  mocks.read.mockReset();
  mocks.open.mockReset();
  mocks.editor.mockReset().mockImplementation((element: HTMLElement) => {
    const editor = document.createElement("div");
    editor.className = "monaco-editor";
    const input = document.createElement("textarea");
    input.className = "inputarea";
    editor.append(input);
    element.append(editor);
    return { dispose: mocks.dispose };
  });
  mocks.dispose.mockReset();
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

describe("RightPane 差异失败重试", () => {
  it.each(["?", "A"] as const)("新增状态 %s 直接读取本地文本", async letter => {
    mocks.read.mockResolvedValue({ kind: "text", content: { text: "class 新增 {}\n", encoding: "GBK", size: 17 } });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const qc = new QueryClient();
    const mark = vi.fn(), next = vi.fn();
    await act(async () => root!.render(<QueryClientProvider client={qc}>
      <RightPane file={{ ...FILE, letter }} mode="diff" onMode={vi.fn()} reviewed={false} busy={false}
        onToggleReviewed={mark} onOpenFile={vi.fn()} onMarkAndNext={next} onResolve={vi.fn()} onLater={vi.fn()} />
    </QueryClientProvider>));
    await flush();
    expect(mocks.read).toHaveBeenLastCalledWith(FILE.path);
    expect(mocks.diff).not.toHaveBeenCalled();
    expect(mocks.editor).toHaveBeenCalledWith(expect.any(HTMLElement), expect.objectContaining({
      language: "java", value: "class 新增 {}\n", readOnly: true, lineNumbers: "on",
    }));
    expect(host.textContent).toContain("1 行新增 · GBK");
    expect(host.textContent).not.toContain("看历史");
    act(() => host!.querySelector<HTMLButtonElement>('[aria-pressed="false"]')!.click());
    expect(mark).toHaveBeenCalledOnce();
    act(() => host!.querySelector<HTMLButtonElement>(".vc-review-next")!.click());
    expect(next).toHaveBeenCalledOnce();
    act(() => host!.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", {
      bubbles: true, key: "ArrowDown", altKey: true,
    })));
    expect(next).toHaveBeenCalledTimes(2);
  });

  it("切换新增文件时按类型显示，并释放源码编辑器", async () => {
    const makeItem = (rel: string, isDir = false) => ({
      ...FILE, letter: "?" as const, rel, path: `${FILE.root}/${rel}`, isDir,
    });
    const source = makeItem("service.upm");
    const image = makeItem("image.png");
    const jar = makeItem("source.jar");
    const pdf = makeItem("huge.pdf");
    const empty = makeItem("empty.txt");
    const dir = makeItem("new-dir", true);
    mocks.read.mockResolvedValueOnce({ kind: "text", content: { text: "<upm />", encoding: "UTF-8", size: 7 } })
      .mockResolvedValueOnce({ kind: "image", mime: "image/png", data: "iVBORw0KGgo=", size: 8 })
      .mockResolvedValueOnce({ kind: "binary", size: 1200, openExternally: false })
      .mockResolvedValueOnce({ kind: "tooLarge", size: 20_971_520, limit: 10_485_760, openExternally: true })
      .mockResolvedValueOnce({ kind: "text", content: { text: "", encoding: "UTF-8", size: 0 } });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const qc = new QueryClient();
    const next = vi.fn();
    const render = async (file: ReturnType<typeof makeItem>) => {
      await act(async () => root!.render(<QueryClientProvider client={qc}>
        <RightPane file={file} mode="diff" onMode={vi.fn()} reviewed={false} busy={false}
          onToggleReviewed={vi.fn()} onOpenFile={vi.fn()} onMarkAndNext={next} onResolve={vi.fn()} onLater={vi.fn()} />
      </QueryClientProvider>));
      await flush();
    };
    const open = (label: string) => act(() => [...host!.querySelectorAll("button")].find(button => button.textContent === label)!.click());

    await render(source);
    expect(mocks.editor).toHaveBeenCalledWith(expect.any(HTMLElement), expect.objectContaining({ language: "ncforge-xml" }));
    await render(image);
    expect(mocks.dispose).toHaveBeenCalledOnce();
    expect(host.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect(host.querySelector(".vc-review-next")).not.toBeNull();
    act(() => host!.querySelector("img")!.dispatchEvent(new Event("error")));
    expect(host.textContent).toContain("无法解码图片");
    await render(jar);
    expect(host.querySelector("img")).toBeNull();
    expect(host.textContent).toContain("JAR 文件");
    open("在文件资源管理器中显示");
    expect(mocks.open).toHaveBeenLastCalledWith("fs_open_file_preview", { path: jar.path });
    await render(pdf);
    expect(host.textContent).toMatch(/超过.*预览上限/);
    open("用系统应用打开");
    expect(mocks.open).toHaveBeenLastCalledWith("fs_open_file_preview", { path: pdf.path });
    await render(empty);
    expect(host.textContent).toContain("空文件");
    await render(dir);
    expect(host.textContent).toContain("新增目录");
    open("打开目录");
    expect(mocks.open).toHaveBeenLastCalledWith("fs_open_file_preview", { path: dir.path });
    expect(mocks.read).toHaveBeenCalledTimes(5);
    expect(mocks.diff).not.toHaveBeenCalled();
  });

  it("读取失败可重试，迟到的读取结果不会覆盖当前文件", async () => {
    let finishFirst!: (value: unknown) => void;
    const file = { ...FILE, letter: "?" as const };
    const selected = { ...file, rel: "second.sql", path: `${FILE.root}/second.sql` };
    mocks.read.mockReturnValueOnce(new Promise(resolve => { finishFirst = resolve; }))
      .mockRejectedValueOnce(new Error("文件已移动"))
      .mockResolvedValueOnce({ kind: "text", content: { text: "SELECT 1;", encoding: "UTF-8", size: 9 } });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const qc = new QueryClient();
    const render = async (active: typeof file) => {
      await act(async () => root!.render(<QueryClientProvider client={qc}>
        <RightPane file={active} mode="diff" onMode={vi.fn()} reviewed={false} busy={false}
          onToggleReviewed={vi.fn()} onOpenFile={vi.fn()} onMarkAndNext={vi.fn()} onResolve={vi.fn()} onLater={vi.fn()} />
      </QueryClientProvider>));
      await flush();
    };
    await render(file);
    await render(selected);
    expect(host.querySelector("[role=alert]")?.textContent).toContain("文件已移动");
    expect(host.querySelector(".vc-review-next")).toBeNull();
    await act(async () => host!.querySelector<HTMLButtonElement>("[role=alert] button")!.click());
    await flush();
    expect(mocks.read).toHaveBeenLastCalledWith(selected.path);
    expect(mocks.editor).toHaveBeenCalledWith(expect.any(HTMLElement), expect.objectContaining({ value: "SELECT 1;" }));
    await act(async () => finishFirst({ kind: "image", mime: "image/png", data: "", size: 0 }));
    await flush();
    expect(host.querySelector("img")).toBeNull();
    expect(host.querySelector(".vc-new-source")).not.toBeNull();
  });
  it("点重试会再请求一次，成功后离开错误态", async () => {
    mocks.diff.mockRejectedValueOnce(new Error("svn: E155004 工作副本被锁"));
    mocks.diff.mockResolvedValueOnce({
      baseText: "",
      workingText: "",
      encoding: "UTF-8",
      eol: "LF",
      baseEmpty: true,
      baseSize: 0,
      workingSize: 0,
      editable: true,
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <QueryClientProvider client={qc}>
          <RightPane
            file={FILE}
            mode="diff"
            onMode={vi.fn()}
            reviewed={false}
            busy={false}
            onToggleReviewed={vi.fn()}
            onOpenFile={vi.fn()}
            onMarkAndNext={vi.fn()}
            onResolve={vi.fn()}
            onLater={vi.fn()}
          />
        </QueryClientProvider>,
      );
    });
    await flush();
    expect(mocks.diff).toHaveBeenCalledTimes(1);

    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent === "重试");
    expect(retry).toBeTruthy();
    await act(async () => { retry!.click(); });
    await flush();

    expect(mocks.diff).toHaveBeenCalledTimes(2);
    // 成功分支没有错误警报（DiffPane 被挡成 null，只剩空壳）
    expect(host.querySelector('[class="vc-alert"]')).toBeNull();
  });

  it("Blame 失败时重试会再算一次", async () => {
    mocks.diff.mockResolvedValue({
      baseText: "a",
      workingText: "a",
      encoding: "UTF-8",
      eol: "LF",
      baseEmpty: false,
      baseSize: 1,
      workingSize: 1,
      editable: true,
    });
    mocks.blame.mockRejectedValueOnce(new Error("svn: E170013 无法连接服务器"));
    mocks.blame.mockResolvedValueOnce({ sourceRevision: 3, text: "a", encoding: "UTF-8", lines: [{ revision: 3, author: "dev", date: 1 }] });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <QueryClientProvider client={qc}>
          <RightPane
            file={FILE}
            mode="blame"
            onMode={vi.fn()}
            reviewed={false}
            busy={false}
            onToggleReviewed={vi.fn()}
            onOpenFile={vi.fn()}
            onMarkAndNext={vi.fn()}
            onResolve={vi.fn()}
            onLater={vi.fn()}
          />
        </QueryClientProvider>,
      );
    });
    await flush();
    expect(mocks.blame).toHaveBeenCalledTimes(1);

    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent === "重试");
    expect(retry).toBeTruthy();
    await act(async () => { retry!.click(); });
    await flush();

    expect(mocks.blame).toHaveBeenCalledTimes(2);
    expect(host.textContent).not.toContain("无法连接服务器");
  });
});

it("清单收起时直接打开清单，展开时可审查第一处可见改动", async () => {
  const { setSideOpen } = await import("../../lib/layoutStore");
  const first = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  setSideOpen(false);
  await act(async () => root!.render(<QueryClientProvider client={new QueryClient()}>
    <RightPane file={null} onFirst={first} mode="diff" onMode={vi.fn()} reviewed={false} busy={false}
      onToggleReviewed={vi.fn()} onOpenFile={vi.fn()} onMarkAndNext={vi.fn()} onResolve={vi.fn()} onLater={vi.fn()} />
  </QueryClientProvider>));
  expect(host.textContent).toContain("打开改动清单");
  act(() => host!.querySelector("button")!.click());
  expect(first).not.toHaveBeenCalled();
  expect(host.textContent).toContain("查看第一处改动");
  act(() => host!.querySelector("button")!.click());
  expect(first).toHaveBeenCalledOnce();
});
