// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useTreeRowWindow } from "./useTreeRowWindow";
import { requestTreeRow, clearTreeRow } from "../../lib/treeRowReveal";
import { applyUiDensity } from "../../lib/uiDensity";
const visibility = vi.hoisted(() => ({ hidden: false }));
vi.mock("../../lib/appVisibility", () => ({ useAppHidden: () => visibility.hidden }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let frames: Map<number, FrameRequestCallback>;
let top = 0, rowHeight = 26;
const indexOfRow = (path: string) => Number(path);
function Probe({ count = 3000, enabled = true, wrapped = false, snapshot }: { count?: number; enabled?: boolean; wrapped?: boolean; snapshot?: unknown }) {
  const win = useTreeRowWindow(count, enabled, indexOfRow, snapshot);
  const branch = <div className="wb-tree-branch" ref={win.ref} data-start={win.start} data-end={win.end} data-height={win.rowH}>
    <div className="wb-row" />
  </div>;
  return <div className="wb-tree-list">{wrapped ? <div className="wb-tree-branch">{branch}</div> : branch}</div>;
}
function frame() {
  const callbacks = [...frames.values()]; frames.clear();
  act(() => callbacks.forEach(callback => callback(0)));
}
beforeEach(() => {
  visibility.hidden = false; top = 0; rowHeight = 26; frames = new Map(); let next = 0;
  document.documentElement.dataset.uiDensity = "standard";
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { const id = ++next; frames.set(id, callback); return id; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(520);
});
afterEach(() => { clearTreeRow("2999"); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function geometry() {
  return vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return { top: this.classList.contains("wb-tree-list") ? 0 : top, height: rowHeight } as DOMRect;
  });
}

it("defers initial and restored geometry, coalesces scrolling and pauses hidden measurements", () => {
  const measure = geometry(); const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const render = () => act(() => root.render(<Probe />));
  try {
    render(); expect(measure).not.toHaveBeenCalled(); frame(); expect(measure).not.toHaveBeenCalled(); frame();
    const branch = host.querySelector("[data-start]")!;
    expect(branch.getAttribute("data-end")).toBe("60"); measure.mockClear();
    top = -260; (host.firstElementChild as HTMLElement).scrollTop = 260; host.firstElementChild!.dispatchEvent(new Event("scroll")); frame();
    expect(branch.getAttribute("data-start")).toBe("0");
    expect(branch.getAttribute("data-end")).toBe("60");
    top = -2600; (host.firstElementChild as HTMLElement).scrollTop = 2600;
    for (let i = 0; i < 30; i++) host.firstElementChild!.dispatchEvent(new Event("scroll"));
    expect(frames.size).toBe(1); frame();
    expect(branch.getAttribute("data-start")).toBe("60");
    expect(branch.getAttribute("data-end")).toBe("160");
    visibility.hidden = true; render(); measure.mockClear();
    host.firstElementChild!.dispatchEvent(new Event("scroll")); act(() => requestTreeRow("2999"));
    frame(); frame(); expect(measure).not.toHaveBeenCalled(); expect(frames.size).toBe(0);
    visibility.hidden = false; render(); expect(measure).not.toHaveBeenCalled(); frame(); frame();
    expect(branch.getAttribute("data-end")).toBe("3000");
    act(() => root.unmount()); expect(frames.size).toBe(0);
  } finally { act(() => root.unmount()); host.remove(); }
});

it("recomputes row density and reveals requested offscreen rows before keyboard lookup", () => {
  geometry(); const host = document.createElement("div"); const root = createRoot(host);
  try {
    act(() => root.render(<Probe />)); frame(); frame();
    const branch = host.querySelector("[data-start]")!;
    rowHeight = 30; applyUiDensity("comfortable"); frame();
    expect(branch.getAttribute("data-height")).toBe("30");
    act(() => requestTreeRow("2999")); expect(branch.getAttribute("data-end")).toBe("3000");
    act(() => root.render(<Probe count={20} enabled={false} />));
    expect(branch.getAttribute("data-start")).toBe("0"); expect(branch.getAttribute("data-end")).toBe("20");
  } finally { act(() => root.unmount()); host.remove(); }
});

it("cancels both initial frames on unmount without measuring detached nodes", () => {
  const measure = geometry(); const host = document.createElement("div"); const root = createRoot(host);
  act(() => root.render(<Probe />)); frame(); act(() => root.unmount()); frame();
  expect(frames.size).toBe(0); expect(measure).not.toHaveBeenCalled();
});

it("scrolling reuses measured geometry even when moving beyond the overscan buffer", () => {
  const measure = geometry(); const host = document.createElement("div"); const root = createRoot(host);
  try {
    act(() => root.render(<Probe />)); frame(); frame(); measure.mockClear();
    const list = host.firstElementChild as HTMLElement;
    for (const offset of [52, 260, 2600, 5200]) {
      list.scrollTop = offset; top = -offset; list.dispatchEvent(new Event("scroll")); frame();
    }
    expect(measure).not.toHaveBeenCalled();
    expect(host.querySelector("[data-start]")!.getAttribute("data-start")).toBe("160");
  } finally { act(() => root.unmount()); host.remove(); }
});

it("far keyboard reveals keep the window bounded rather than mounting every intervening row", () => {
  geometry(); const host = document.createElement("div"); const root = createRoot(host);
  try {
    act(() => root.render(<Probe />)); frame(); frame();
    act(() => requestTreeRow("2999"));
    const branch = host.querySelector("[data-start]")!;
    expect(Number(branch.getAttribute("data-end")) - Number(branch.getAttribute("data-start"))).toBeLessThanOrEqual(81);
    expect(branch.getAttribute("data-end")).toBe("3000");
    act(() => requestTreeRow("0"));
    expect(branch.getAttribute("data-start")).toBe("0");
    expect(Number(branch.getAttribute("data-end"))).toBeLessThanOrEqual(81);
  } finally { act(() => root.unmount()); host.remove(); }
});

it("remeasures content offsets when an ancestor branch resizes above the window", () => {
  let resize: ResizeObserverCallback | undefined; const observed: Element[] = [];
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: ResizeObserverCallback) { resize = callback; }
    observe(element: Element) { observed.push(element); }
    disconnect() {}
  });
  const measure = geometry(); const host = document.createElement("div"); const root = createRoot(host);
  try {
    act(() => root.render(<Probe wrapped />)); frame(); frame();
    expect(observed).toContain(host.querySelector(".wb-tree-list > .wb-tree-branch"));
    measure.mockClear(); top = 520; resize!([], {} as ResizeObserver); frame();
    expect(measure).toHaveBeenCalledTimes(3);
    (host.firstElementChild as HTMLElement).scrollTop = 2600; top = -2080;
    host.firstElementChild!.dispatchEvent(new Event("scroll")); frame();
    expect(host.querySelector("[data-start]")!.getAttribute("data-start")).toBe("40");
  } finally { act(() => root.unmount()); host.remove(); }
});

it("restores a bounded window after inline editing or child expansion ends without scrolling", () => {
  geometry(); const host = document.createElement("div"); const root = createRoot(host);
  try {
    act(() => root.render(<Probe />)); frame(); frame();
    act(() => root.render(<Probe enabled={false} />));
    const branch = host.querySelector("[data-start]")!; expect(branch.getAttribute("data-end")).toBe("3000");
    act(() => root.render(<Probe />)); frame(); frame();
    expect(branch.getAttribute("data-end")).toBe("60");
  } finally { act(() => root.unmount()); host.remove(); }
});

it("invalidates cached offsets when another project's expansion changes the tree snapshot", () => {
  const measure = geometry(); const host = document.createElement("div"); const root = createRoot(host);
  try {
    act(() => root.render(<Probe snapshot={{}} />)); frame(); frame(); measure.mockClear();
    top = 520; act(() => root.render(<Probe snapshot={{}} />)); frame(); frame();
    expect(measure).toHaveBeenCalledTimes(3);
    (host.firstElementChild as HTMLElement).scrollTop = 2600; top = -2080;
    host.firstElementChild!.dispatchEvent(new Event("scroll")); frame();
    expect(host.querySelector("[data-start]")!.getAttribute("data-start")).toBe("40");
  } finally { act(() => root.unmount()); host.remove(); }
});
