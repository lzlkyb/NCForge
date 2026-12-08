// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { JsonInspector } from "./JsonInspector";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); });
const button = (text: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === text);

it("小 JSON 可以切树形查看，切回来还是原文", () => {
  const text = '{"a":1,"b":[2,3]}';
  act(() => root.render(<JsonInspector text={text} json />));
  act(() => button("树形查看")!.click());
  expect(host.querySelector(".dbx-json-tree")?.textContent).toContain("根节点");
  expect(host.querySelector("pre")).toBeNull();
  act(() => button("格式化文本")!.click());
  expect(host.querySelector("pre")?.textContent).toBe(text);
});

/**
 * 4 MiB 的二进制值 hex 回来是 8M 字符；`JSON.parse` 会把它展开成一座对象图，
 * 面板直接卡死。所以大值既不建树，也不 parse——用 spy 证明 parse 根本没被调用
 * （只看「按钮不见了」不够：解析可能发生在别处）。
 */
it("超过 1M 字符不建树，也不偷偷 JSON.parse", () => {
  const parse = vi.spyOn(JSON, "parse");
  const text = `{"a":"${"x".repeat(1_000_001)}"}`;
  act(() => root.render(<JsonInspector text={text} json />));
  expect(button("树形查看")).toBeUndefined();
  expect(parse).not.toHaveBeenCalled();
  expect(host.querySelector("pre")?.textContent?.length).toBe(text.length);
});

it("json=false 时不解析也不给树形入口（原始 Hex 视图）", () => {
  const parse = vi.spyOn(JSON, "parse");
  act(() => root.render(<JsonInspector text='{"a":1}' json={false} />));
  expect(button("树形查看")).toBeUndefined();
  expect(parse).not.toHaveBeenCalled();
});
