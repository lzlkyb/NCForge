// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GridTextEditor } from "./GridTextEditor";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const realRects = Element.prototype.getClientRects;
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  Element.prototype.getClientRects = (() => [{ width: 8, height: 8 }]) as unknown as Element["getClientRects"];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  Element.prototype.getClientRects = realRects;
  await act(async () => root.unmount());
  host.remove();
});

function Harness({ onClose, onChange = () => {} }: { onClose: () => void; onChange?: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" onClick={() => setOpen(true)}>打开</button>
    {open && <GridTextEditor column="CODE" value="abc" onChange={onChange}
      onClose={() => { setOpen(false); onClose(); }} />}
  </>;
}
const open = async () => {
  await act(async () => host.querySelector<HTMLButtonElement>("button")!.click());
  return document.querySelector<HTMLTextAreaElement>(".dbx-textedit-area")!;
};
const key = async (target: Element, init: KeyboardEventInit) => {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  await act(async () => { target.dispatchEvent(event); });
  return event;
};

it("data-autofocus 聚焦文本框，Tab 环住且关闭后焦点归还", async () => {
  const onClose = vi.fn();
  await act(async () => root.render(<Harness onClose={onClose} />));
  const opener = host.querySelector<HTMLButtonElement>("button")!;
  act(() => opener.focus());
  const area = await open();
  expect(document.activeElement).toBe(area);
  expect(area.selectionStart).toBe(0);
  expect(area.selectionEnd).toBe(3);

  const apply = document.querySelector<HTMLButtonElement>(".dbx-textedit-foot .pri")!;
  act(() => apply.focus());
  await key(apply, { key: "Tab" });
  expect(document.activeElement).toBe(area);
  await key(area, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(apply);

  await key(area, { key: "Escape" });
  expect(onClose).toHaveBeenCalledOnce();
  expect(document.querySelector(".dbx-textedit")).toBeNull();
  expect(document.activeElement).toBe(opener);
});

it("IME 组词中的 Ctrl+Enter 不应用，普通 Ctrl+Enter 才应用", async () => {
  const onClose = vi.fn();
  const onChange = vi.fn();
  await act(async () => root.render(<Harness onClose={onClose} onChange={onChange} />));
  const area = await open();
  await key(area, { key: "Enter", ctrlKey: true, isComposing: true });
  const legacy = new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true });
  Object.defineProperty(legacy, "keyCode", { value: 229 });
  await act(async () => { area.dispatchEvent(legacy); });
  expect(onChange).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  expect(document.querySelector(".dbx-textedit")).not.toBeNull();

  await key(area, { key: "Enter", ctrlKey: true });
  expect(onChange).toHaveBeenCalledWith("abc");
  expect(onClose).toHaveBeenCalledOnce();
  expect(document.querySelector(".dbx-textedit")).toBeNull();
});

it("IME Esc 只收候选窗，普通 Esc 才关闭", async () => {
  const onClose = vi.fn();
  await act(async () => root.render(<Harness onClose={onClose} />));
  const area = await open();
  await key(area, { key: "Escape", isComposing: true });
  const legacy = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  Object.defineProperty(legacy, "keyCode", { value: 229 });
  await act(async () => { area.dispatchEvent(legacy); });
  expect(onClose).not.toHaveBeenCalled();
  expect(document.querySelector(".dbx-textedit")).not.toBeNull();

  await key(area, { key: "Escape" });
  expect(onClose).toHaveBeenCalledOnce();
  expect(document.querySelector(".dbx-textedit")).toBeNull();
});
