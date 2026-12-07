// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useLocalOutline } from "./useLocalOutline";
import { currentDocumentOutline } from "../lib/documentOutlineModel";
import type { FlatSymbol } from "../lib/symbols";
const h = vi.hoisted(() => ({ request: vi.fn(), model: null as unknown }));
vi.mock("../lib/editorStore", () => ({ getModel: () => h.model }));
vi.mock("../lib/outlineWorkerHost", () => ({ requestOutline: h.request }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const path = "C:/w/A.java";
const symbol: FlatSymbol = { name: "fresh", kind: 5, container: "", line: 1, column: 1, startLine: 1, endLine: 5, depth: 0 };
let host: HTMLDivElement, root: Root, version: number;
let listeners: Set<() => void>, replies: ((symbols: FlatSymbol[]) => void)[];
let getValue: ReturnType<typeof vi.fn>;
function Reader() { return <span>{useLocalOutline(path).map(s => s.name).join(",")}</span>; }
beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal("Worker", class {}); version = 1; listeners = new Set(); replies = [];
  getValue = vi.fn(() => " ".repeat(40000));
  h.model = { getValue, getValueLength: () => 40000, getVersionId: () => version,
    onDidChangeContent: (cb: () => void) => { listeners.add(cb); return { dispose: () => listeners.delete(cb) }; },
    onWillDispose: () => ({ dispose() {} }) };
  h.request.mockReset().mockImplementation((_path, _text, reply) => { replies.push(reply); return vi.fn(); });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });
it("breadcrumb, outline and sticky scope share one parse and one full-text copy per version", async () => {
  await act(async () => { root.render(<><Reader /><Reader /></>); currentDocumentOutline(path); });
  expect(h.request).toHaveBeenCalledTimes(1); expect(getValue).toHaveBeenCalledTimes(1);
  act(() => replies[0]([symbol]));
  expect(host.textContent).toBe("freshfresh");
  expect(currentDocumentOutline(path)).toEqual([symbol]);
  expect(h.request).toHaveBeenCalledTimes(1);
});
it("rapid edits coalesce and a late worker reply cannot restore obsolete symbols", async () => {
  await act(async () => root.render(<><Reader /><Reader /></>));
  act(() => { version++; listeners.forEach(cb => cb()); version++; listeners.forEach(cb => cb()); });
  await act(async () => { vi.advanceTimersByTime(180); });
  expect(h.request).toHaveBeenCalledTimes(2); expect(getValue).toHaveBeenCalledTimes(2);
  act(() => { replies[1]([symbol]); replies[0]([{ ...symbol, name: "stale" }]); });
  expect(host.textContent).toBe("freshfresh");
});
