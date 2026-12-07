import { beforeEach, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ provider: null as unknown, blank: vi.fn() }));
vi.mock("./monacoSetup", () => ({ monaco: { languages: { registerInlayHintsProvider: (_: string, provider: unknown) => { h.provider = provider; } } } }));
vi.mock("./langProviderContext", () => ({ context: vi.fn() }));
vi.mock("./lang", () => ({ langRequest: vi.fn(), langCapabilityEpoch: () => 1 }));
vi.mock("./editorPrefs", () => ({ getEditorPrefs: () => ({ inlayHints: true }) }));
vi.mock("./workspaceEpoch", () => ({ workspaceEpoch: () => 1 }));
vi.mock("./javaModel", async importOriginal => {
  const original = await importOriginal<typeof import("./javaModel")>();
  h.blank.mockImplementation(original.blankLiterals); return { ...original, blankLiterals: h.blank };
});
import { registerJavaParameterHints } from "./javaParameterHints";
beforeEach(() => { h.blank.mockClear(); registerJavaParameterHints(); });
it("scrolling a saved version copies and masks source once; an edit refreshes it", async () => {
  let version = 1;
  const model = { getValue: vi.fn(() => "// comment\n".repeat(3000)), getVersionId: () => version, isDisposed: () => false,
    getOffsetAt: ({ lineNumber }: { lineNumber: number }) => (lineNumber - 1) * 11, getLineMaxColumn: () => 11 };
  const provider = h.provider as { provideInlayHints: (model: unknown, range: unknown, token: unknown) => Promise<unknown> };
  const read = (start: number) => provider.provideInlayHints(model, { startLineNumber: start, endLineNumber: start + 20 }, { isCancellationRequested: false });
  for (let i = 1; i <= 10; i++) await read(i);
  expect(model.getValue).toHaveBeenCalledTimes(1); expect(h.blank).toHaveBeenCalledTimes(1);
  version++; await read(1);
  expect(model.getValue).toHaveBeenCalledTimes(2); expect(h.blank).toHaveBeenCalledTimes(2);
});
