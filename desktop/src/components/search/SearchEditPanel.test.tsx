// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SearchEditPanel } from "./SearchEditPanel";
import type { ResultHit } from "../../lib/searchResults";
import type { SearchHit } from "../../lib/search";

const mocks = vi.hoisted(() => ({
  readFile: vi.fn(),
  save: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("../../lib/workspace", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/workspace")>();
  return { ...actual, readFile: mocks.readFile };
});
vi.mock("../../lib/searchEdit", () => ({ saveLineEdits: mocks.save }));
vi.mock("../ui/toast", () => ({ toast: mocks.toast }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

const hit = (over: Partial<SearchHit> = {}): SearchHit => ({
  path: "p/A.java",
  line: 2,
  text: "b",
  ranges: [{ start: 0, end: 1 }],
  ...over,
});

const content = (text: string) => ({
  text,
  encoding: "UTF-8",
  hasBom: false,
  eol: "CRLF",
  lossless: true,
  size: text.length,
  mtimeMs: 100,
});

const render = async (hits: ResultHit[]) => {
  const onClose = vi.fn();
  await act(async () =>
    root.render(<SearchEditPanel hits={hits} root={"C:\\w"} onClose={onClose} />),
  );
  return { onClose };
};

const input = () => container.querySelector<HTMLInputElement>("input")!;

const inputs = () => [...container.querySelectorAll<HTMLInputElement>("input")];

const typeInto = async (el: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const type = (value: string) => typeInto(input(), value);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.readFile.mockResolvedValue(content("a\nb\nc"));
  mocks.save.mockResolvedValue({
    filesChanged: 1,
    linesChanged: 1,
    // 新契约：saved 带 root（跨工程同名路径要能标对行）
    saved: [{ root: "C:\\w", path: "p/A.java", line: 2, value: "B" }],
    skipped: [],
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("SearchEditPanel", () => {
  it("保存复用主题主按钮入口，未修改时禁用、修改后可保存", async () => {
    await render([hit()]);
    const save = [...container.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.startsWith("保存"))!;
    expect(save.disabled).toBe(true);
    expect(save.classList.contains("ui-button")).toBe(true);
    expect(save.dataset.variant).toBe("default");
    await type("B");
    expect(save.disabled).toBe(false);
    expect(save.textContent).toContain("1 行");
  });

  it("读磁盘整行（不是结果里的截断文本），改完按行写回", async () => {
    const { onClose } = await render([hit()]);

    expect(input().value).toBe("b");
    await type("B");
    const save = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      (b.textContent ?? "").startsWith("保存"),
    )!;
    expect(save.textContent).toContain("1 行");
    await act(async () => save.click());

    expect(mocks.readFile).toHaveBeenCalledWith("C:\\w\\p\\A.java");
    // 新签名：root 在每条草稿里（跨工程同名路径要能各自写回）
    expect(mocks.save).toHaveBeenCalledWith([
      { path: "p/A.java", line: 2, original: "b", value: "B", root: "C:\\w" },
    ]);
    expect(onClose).toHaveBeenCalledWith(true);
  });

  it("部分写回时停在预览里逐条列出跳过原因，关闭后再刷新结果", async () => {
    mocks.save.mockResolvedValue({
      filesChanged: 1,
      linesChanged: 1,
      saved: [{ root: "C:\\w", path: "p/A.java", line: 2, value: "B" }],
      skipped: ["p/B.java：编码或换行无法无损写回，已跳过"],
    });
    const { onClose } = await render([hit()]);

    await type("B");
    const save = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      (b.textContent ?? "").startsWith("保存"),
    )!;
    await act(async () => save.click());

    expect(container.textContent).toContain("编码或换行无法无损写回");
    expect(onClose).not.toHaveBeenCalled();
    // 已写回的行换成新的原文，不会被当成「需要再保存一次」
    expect(input().value).toBe("B");
    expect(save.disabled).toBe(true);

    const close = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => (b.textContent ?? "") === "关闭",
    )!;
    await act(async () => close.click());
    expect(onClose).toHaveBeenCalledWith(true);
  });

  it("跨工程同名路径部分写回：只把对应工程的行标成新原文，草稿也只清那一条", async () => {
    // 同一份相对路径、同一行号，分属两个工程：写回的只有 newar 那个。
    // 回归钉：匹配键少了 root 会把两个行都标成「已保存」，lib 的行下次
    // 保存被误判「搜索后这一行已被改动」而跳过——用户永远存不进去。
    mocks.save.mockResolvedValue({
      filesChanged: 1,
      linesChanged: 1,
      saved: [{ root: "C:\\w\\newar", path: "p/A.java", line: 2, value: "B" }],
      skipped: ["p/A.java：混合换行（CRLF 与 LF 混用），已跳过"],
    });
    const { onClose } = await render([
      { ...hit(), root: "C:\\w\\newar", project: "newar" },
      { ...hit(), root: "C:\\w\\lib", project: "lib" },
    ]);
    expect(inputs()).toHaveLength(2);
    await typeInto(inputs()[0], "B");
    await typeInto(inputs()[1], "B");
    const save = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      (b.textContent ?? "").startsWith("保存"),
    )!;
    await act(async () => save.click());

    // newar 的行：原文换成 B、草稿清掉、不再算「待保存」
    expect(inputs()[0].value).toBe("B");
    expect(inputs()[0].closest("[data-changed]")).toBeNull();
    // lib 的行：原文没动、草稿还在，仍然待保存——不能被人家的写回顶掉
    expect(inputs()[1].value).toBe("B");
    expect(inputs()[1].closest("[data-changed]")).not.toBeNull();
    expect(container.textContent).toContain("混合换行");
    expect(onClose).not.toHaveBeenCalled();
    // 还剩一行待保存：按钮仍可用（草稿确实只清了写回那条）
    expect(save.disabled).toBe(false);
    expect(save.textContent).toContain("1 行");
  });

  it("读取失败的文件列在顶部，不显示可编辑行", async () => {
    mocks.readFile.mockRejectedValue(new Error("拒绝访问"));
    await render([hit()]);

    expect(container.textContent).toContain("p/A.java");
    expect(container.textContent).toContain("拒绝访问");
    expect(container.querySelector("input")).toBeNull();
  });

  it("Esc 关闭预览", async () => {
    const { onClose } = await render([hit()]);
    await act(async () => {
      container.firstElementChild!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(onClose).toHaveBeenCalled();
  });
});
