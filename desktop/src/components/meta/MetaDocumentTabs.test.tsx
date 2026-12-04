// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MetaDocumentTabs } from "./MetaDocumentTabs";
import type { MetaDocument } from "../../hooks/useMetaDocuments";

vi.mock("../ui/icon", () => ({ Icon: () => null }));
vi.mock("../ui/SelectionIndicator", () => ({ SelectionIndicator: () => null }));

/**
 * 页签只用到 entry 的名字与 draft.steps，其余字段与这里的行为无关；
 * 完整构造一个 MetaDocument 要二十来个字段，反而看不清在断言什么。
 */
const doc = (key: string, name: string, displayName: string, steps = 0): MetaDocument => ({
  key,
  entry: { name, displayName, path: `D:/m/${name}.bmf` },
  draft: { steps: Array.from({ length: steps }, (_, i) => ({ id: String(i) })) },
} as unknown as MetaDocument);

let root: Root, host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const render = (documents: MetaDocument[], active: string, counts?: { error: number; warn: number; info: number }) =>
  act(() => root.render(<MetaDocumentTabs documents={documents} active={active} locked={false} counts={counts}
    onSelect={vi.fn()} onClose={vi.fn()} />));
const tabs = () => [...host.querySelectorAll<HTMLElement>(".meta-document-tab")];
const label = (tab: HTMLElement) => tab.querySelector("button")?.textContent ?? "";

describe("元数据文档页签", () => {
  it("有显示名时补上文件名，没有时不再重复一次", () => {
    // 解析失败的组件后端给的是 display_name = ""，主标签已经退回文件名。
    render([doc("a", "broken", ""), doc("b", "bd_material", "物料主档")], "a");
    expect(label(tabs()[0])).toBe("broken");
    expect(label(tabs()[1])).toBe("物料主档bd_material");
  });

  it("显示名与文件名相同时也不重复", () => {
    render([doc("a", "demo", "demo")], "a");
    expect(label(tabs()[0])).toBe("demo");
  });

  it("待保存步数只在活动页签上带严重度徽标", () => {
    render([doc("a", "x", "甲", 2), doc("b", "y", "乙", 1)], "a", { error: 1, warn: 2, info: 0 });
    expect(tabs()[0].querySelector(".meta-tab-n")?.textContent).toBe("2");
    expect(tabs()[0].querySelector(".meta-tab-sev")?.textContent).toBe("12");
    expect(tabs()[1].querySelector(".meta-tab-n")?.textContent).toBe("1");
    expect(tabs()[1].querySelector(".meta-tab-sev")).toBeNull();
  });
});
