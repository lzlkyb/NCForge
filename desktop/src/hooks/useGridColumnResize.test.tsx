// @vitest-environment jsdom
/**
 * 列宽拖拽的 rAF 节流。
 *
 * 这条改动的风险不在“变快了”，而在**松手时丢掉最后一帧**：`widthRef` 是 rAF 回调
 * 才写的，如果 pointerup 直接读它，`onWidths` 会把上一帧的宽度写进布局——表现是
 * “拖到 180 松手，列宽停在 165”。所以下面两条各自钉一个方向：
 * 1. 同一帧内多个 pointermove 只结算一次（否则节流等于没做）；
 * 2. 松手时还没结算的那一帧必须补上（否则写进去的是旧值）。
 */
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useGridColumnResize } from "./useGridColumnResize";
import type { Cell, ColumnMeta } from "../lib/dbApi";

/** 手动驱动的 rAF：测试要能精确控制“这一帧还没跑”这个状态。 */
let frames: { id: number; cb: FrameRequestCallback }[] = [];
let nextId = 0;
const flushFrame = () => {
  const q = frames;
  frames = [];
  act(() => q.forEach((f) => f.cb(0)));
};

const pe = (type: string, clientX: number, buttons = 1) =>
  new MouseEvent(type, { clientX, buttons, bubbles: true });

let latest: ReturnType<typeof useGridColumnResize>;
let current: number[] = [];
const onWidths = vi.fn();

const columns = [{ name: "A" }, { name: "B" }] as unknown as ColumnMeta[];
const rows: Cell[][] = [];

function Probe() {
  const [w, setW] = useState<number[]>([100, 200]);
  current = w;
  latest = useGridColumnResize({
    columns,
    rows,
    ws: w,
    widths: w,
    setWidths: setW,
    onWidths,
  });
  return null;
}

let root: Root | null = null;
const mount = () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(<Probe />));
};

beforeEach(() => {
  frames = [];
  nextId = 0;
  onWidths.mockClear();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    const id = ++nextId;
    frames.push({ id, cb });
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames = frames.filter((f) => f.id !== id);
  });
  mount();
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("useGridColumnResize 的 rAF 合并", () => {
  it("同一帧内的多次移动只排队一帧，且按最后一次的位置结算", () => {
    act(() => latest.resize(0, 100));
    act(() => {
      window.dispatchEvent(pe("pointermove", 150));
      window.dispatchEvent(pe("pointermove", 160));
      window.dispatchEvent(pe("pointermove", 170));
    });
    expect(frames).toHaveLength(1);
    flushFrame();
    expect(current[0]).toBe(170);
    expect(current[1]).toBe(200);
  });

  it("松手时还没结算的那一帧必须补上，否则记录的是上一帧的宽度", () => {
    act(() => latest.resize(0, 100));
    act(() => window.dispatchEvent(pe("pointermove", 180)));
    expect(frames).toHaveLength(1);
    // 还没 flush 就松手：如果只读 widthRef，这里是 undefined / 旧值
    act(() => window.dispatchEvent(pe("pointerup", 180, 0)));
    expect(onWidths).toHaveBeenCalledWith(0, 180);
    expect(current[0]).toBe(180);
  });

  it("原地松手不写布局（否则自动宽度会被固化成手调值）", () => {
    act(() => latest.resize(0, 100));
    act(() => window.dispatchEvent(pe("pointerup", 100, 0)));
    expect(onWidths).not.toHaveBeenCalled();
  });
});
