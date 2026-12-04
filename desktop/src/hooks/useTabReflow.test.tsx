// @vitest-environment jsdom
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useTabReflow } from "./useTabReflow";
const visibility = vi.hoisted(() => ({ hidden: false, reduced: false }));
vi.mock("../lib/appVisibility", () => ({ useAppHidden: () => visibility.hidden }));
vi.mock("./usePrefersReducedMotion", () => ({ usePrefersReducedMotion: () => visibility.reduced }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const nativeAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");
let frames: Map<number, FrameRequestCallback>;
beforeEach(() => {
  visibility.hidden = false; visibility.reduced = false;
  frames = new Map(); let next = 0;
  vi.stubGlobal("requestAnimationFrame", vi.fn((callback: FrameRequestCallback) => { const id = ++next; frames.set(id, callback); return id; }));
  vi.stubGlobal("cancelAnimationFrame", vi.fn((id: number) => frames.delete(id)));
});
afterEach(() => {
  vi.restoreAllMocks(); vi.unstubAllGlobals();
  if (nativeAnimate) Object.defineProperty(HTMLElement.prototype, "animate", nativeAnimate); else Reflect.deleteProperty(HTMLElement.prototype, "animate");
});
function frame() {
  const callbacks = [...frames.values()]; frames.clear();
  act(() => callbacks.forEach(callback => callback(0)));
}
function Probe({ tabs }: { tabs: string[] }) {
  const container = useRef<HTMLDivElement>(null); useTabReflow(container, tabs.join("|"));
  return <><div ref={container}>{tabs.map((path, i) => <div key={path} role="tab" data-path={path} data-index={i}>{path}</div>)}</div><textarea defaultValue="draft" /></>;
}
function mockGeometry(order?: string[]) {
  return vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    order?.push("read"); const left = Number(this.dataset.index ?? 0) * 100;
    return { left, top: 0, right: left + 600, bottom: 30, width: 600, height: 30, x: left, y: 0, toJSON() {} } as DOMRect;
  });
}

it("animates retained labels on close, preserves document DOM and cancels frames on exit", () => {
  const running: { cancel: ReturnType<typeof vi.fn>; finished: Promise<void> }[] = [];
  const animate = vi.fn(() => { const animation = { cancel: vi.fn(), finished: new Promise<void>(() => {}) }; running.push(animation); return animation; });
  Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
  mockGeometry();
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    act(() => root.render(<Probe tabs={["A", "B", "C"]} />)); const input = host.querySelector("textarea");
    frame(); frame(); expect(animate).not.toHaveBeenCalled();
    act(() => root.render(<Probe tabs={["B", "C"]} />));
    expect(animate).toHaveBeenCalledTimes(2); expect(host.querySelector("textarea")).toBe(input);
    act(() => root.unmount()); expect(running.every(animation => animation.cancel.mock.calls.length === 1)).toBe(true);
  } finally { act(() => root.unmount()); host.remove(); }
});

it("skips hidden geometry and refreshes the return baseline after a rendering opportunity without animation", () => {
  const animate = vi.fn(() => ({ cancel: vi.fn(), finished: new Promise<void>(() => {}) }));
  Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
  const measure = mockGeometry();
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    act(() => root.render(<Probe tabs={["A", "B", "C"]} />));
    expect(measure).not.toHaveBeenCalled(); frame(); expect(measure).not.toHaveBeenCalled(); frame();
    expect(measure).toHaveBeenCalledTimes(3); measure.mockClear();
    visibility.hidden = true;
    act(() => root.render(<Probe tabs={["A", "B", "C"]} />));
    act(() => root.render(<Probe tabs={["B", "C"]} />));
    frame(); frame(); expect(measure).not.toHaveBeenCalled();
    visibility.hidden = false;
    act(() => root.render(<Probe tabs={["B", "C"]} />));
    expect(measure).not.toHaveBeenCalled(); frame(); expect(measure).not.toHaveBeenCalled(); frame();
    expect(measure).toHaveBeenCalledTimes(2); expect(animate).not.toHaveBeenCalled();
    expect(frames.size).toBe(0);
    act(() => root.render(<Probe tabs={["C"]} />));
    expect(animate).toHaveBeenCalledTimes(1);
  } finally { act(() => root.unmount()); host.remove(); }
});

it("cancels pending baseline frames on hide and unmount and performs no reduced-motion measurements", () => {
  const measure = mockGeometry();
  const host = document.createElement("div"); const root = createRoot(host);
  try {
    act(() => root.render(<Probe tabs={["A", "B"]} />)); frame();
    visibility.hidden = true; act(() => root.render(<Probe tabs={["A", "B"]} />));
    expect(frames.size).toBe(0); frame(); expect(measure).not.toHaveBeenCalled();
    visibility.hidden = false; visibility.reduced = true;
    act(() => root.render(<Probe tabs={["A", "B"]} />));
    act(() => root.render(<Probe tabs={["B"]} />));
    frame(); frame(); expect(measure).not.toHaveBeenCalled();
    visibility.reduced = false; act(() => root.render(<Probe tabs={["B"]} />));
    expect(frames.size).toBe(1); act(() => root.unmount());
    expect(frames.size).toBe(0); frame(); expect(measure).not.toHaveBeenCalled();
  } finally { act(() => root.unmount()); host.remove(); }
});

it("batches closing geometry before animation writes and cancels running animations when hidden", () => {
  const order: string[] = []; const cancel = vi.fn(() => order.push("cancel"));
  const animate = vi.fn(() => { order.push("animate"); return { cancel, finished: new Promise<void>(() => {}) }; });
  Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
  mockGeometry(order);
  const host = document.createElement("div"); const root = createRoot(host);
  try {
    act(() => root.render(<Probe tabs={["A", "B", "C"]} />)); frame(); frame(); order.length = 0;
    act(() => root.render(<Probe tabs={["B", "C"]} />));
    expect(order).toEqual(["read", "read", "read", "animate", "animate"]);
    expect(host.querySelector("[data-tab-reflow]")).not.toBeNull();
    order.length = 0; visibility.hidden = true;
    act(() => root.render(<Probe tabs={["B", "C"]} />));
    expect(order).toEqual(["cancel", "cancel"]);
    expect(host.querySelector("[data-tab-reflow]")).toBeNull();
  } finally { act(() => root.unmount()); host.remove(); }
});
