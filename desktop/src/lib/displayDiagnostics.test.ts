// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { collectDisplayDiagnostics } from "./displayDiagnostics";

const fontSet = (load = vi.fn().mockResolvedValue([{}])) => ({
  status: "loaded", load,
  forEach: (fn: (face: Partial<FontFace>) => void) => {
    fn({ family: '"Noto Sans SC"', status: "loaded", weight: "100 900", style: "normal" });
    fn({ family: "JetBrains Mono", status: "error", weight: "100 800", style: "normal" });
    fn({ family: "Private customer font", status: "loaded" });
  },
});
beforeEach(() => {
  document.body.innerHTML = '<div class="dbx-grid"><div class="dbx-gc">customer SQL secret</div></div>';
  document.body.style.cssText = 'font: 400 13px "Noto Sans SC"; opacity: 1';
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    font: "", measureText: (text: string) => ({ width: text.length * 7 }),
  } as CanvasRenderingContext2D);
  Object.defineProperty(document, "fonts", { configurable: true, value: fontSet() });
});
afterEach(() => {
  vi.restoreAllMocks(); vi.useRealTimers(); document.body.innerHTML = "";
  delete (document as unknown as { fonts?: FontFaceSet }).fonts;
});

it("captures fixed sample metrics and bundled font failures without page text", async () => {
  const snapshot = await collectDisplayDiagnostics();
  expect(snapshot.captureStatus).toBe("ok");
  expect("fonts" in snapshot && snapshot.fonts.initialFaces?.faces).toEqual([
    { family: "Noto Sans SC", status: "loaded", weight: "100 900", style: "normal" },
    { family: "JetBrains Mono", status: "error", weight: "100 800", style: "normal" },
  ]);
  expect("surfaces" in snapshot && snapshot.surfaces.find(s => s.role === "interface")).toMatchObject({
    present: true, fontSize: 13, latinWidth: 252, chineseWidth: 77,
  });
  expect("surfaces" in snapshot && snapshot.surfaces.find(s => s.role === "editor")).toEqual({ role: "editor", present: false });
  expect(JSON.stringify(snapshot)).not.toMatch(/customer SQL secret|Private customer font/);
});

it("reports matching zero faces as missing rather than a successful font check", async () => {
  Object.defineProperty(document, "fonts", { configurable: true, value: fontSet(vi.fn().mockResolvedValue([])) });
  const snapshot = await collectDisplayDiagnostics();
  expect("fonts" in snapshot && snapshot.fonts.probe.probes).toEqual([
    { family: "Noto Sans SC", status: "missing", matchedFaces: 0 },
    { family: "JetBrains Mono", status: "missing", matchedFaces: 0 },
  ]);
});

it("samples a visible editor instead of a retained hidden tab", async () => {
  document.body.innerHTML = '<section hidden><div class="monaco-editor"><div class="view-lines" style="font-family: HiddenFont"></div></div></section>' +
    '<div class="monaco-editor"><div class="view-lines" style="font-family: VisibleFont"></div></div>';
  vi.mocked(Element.prototype.getClientRects).mockImplementation(function (this: Element) {
    return (this.closest("[hidden]") ? [] : [{}]) as unknown as DOMRectList;
  });
  const snapshot = await collectDisplayDiagnostics();
  expect("surfaces" in snapshot && snapshot.surfaces.find(s => s.role === "editor")).toMatchObject({
    present: true, requestedFamily: "VisibleFont",
  });
});

it("a rejected font probe records failure without exposing URL/error contents", async () => {
  Object.defineProperty(document, "fonts", { configurable: true, value: fontSet(vi.fn().mockRejectedValue(new Error("secret URL"))) });
  const snapshot = await collectDisplayDiagnostics();
  expect("fonts" in snapshot && snapshot.fonts.probe.probes.every(p => p.status === "error")).toBe(true);
  expect(JSON.stringify(snapshot)).not.toContain("secret URL");
});

it("an unresolved font load is bounded and releases its timeout", async () => {
  vi.useFakeTimers();
  Object.defineProperty(document, "fonts", { configurable: true, value: fontSet(vi.fn().mockReturnValue(new Promise(() => {}))) });
  const pending = collectDisplayDiagnostics(50);
  await vi.advanceTimersByTimeAsync(50);
  const snapshot = await pending;
  expect("fonts" in snapshot && snapshot.fonts.probe.status).toBe("timeout");
  expect(vi.getTimerCount()).toBe(0);
});

it("missing FontFaceSet and canvas keep unknown values instead of blocking export", async () => {
  Object.defineProperty(document, "fonts", { configurable: true, value: undefined });
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);
  const snapshot = await collectDisplayDiagnostics();
  expect("fonts" in snapshot && snapshot.fonts.probe.status).toBe("unsupported");
  expect("surfaces" in snapshot && snapshot.surfaces[0]).toMatchObject({ latinWidth: null, chineseWidth: null });
  expect("referenceAfterProbe" in snapshot && snapshot.referenceAfterProbe.metrics.every(metric => metric.latinWidth === null)).toBe(true);
});

it("fixed references use six explicit font/weight combinations before and after font loading", async () => {
  let loaded = false;
  const requests: string[] = [];
  const context = { font: "", measureText: (text: string) => { requests.push(context.font); return { width: text.length * (loaded ? 8 : 7) }; } };
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(context as unknown as CanvasRenderingContext2D);
  Object.defineProperty(document, "fonts", { configurable: true, value: fontSet(vi.fn(async () => { loaded = true; return [{}]; })) });
  const snapshot = await collectDisplayDiagnostics();
  expect("referenceBeforeProbe" in snapshot && snapshot.referenceBeforeProbe.version).toBe(1);
  if (!("referenceAfterProbe" in snapshot)) throw new Error("missing references");
  expect(snapshot.referenceAfterProbe.metrics.map(metric => [metric.role, metric.weight, metric.fontSize])).toEqual([
    ["interface", 400, 13], ["interface", 500, 13], ["interface", 600, 13],
    ["code", 400, 13], ["code", 500, 13], ["code", 600, 13],
  ]);
  expect(snapshot.referenceBeforeProbe.metrics[0].latinWidth).toBe(252);
  expect(snapshot.referenceAfterProbe.metrics[0].latinWidth).toBe(288);
  expect(requests).toContain('600 13px "JetBrains Mono", "Noto Sans SC", Consolas, monospace');
});
