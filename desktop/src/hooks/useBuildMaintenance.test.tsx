// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CleanReport } from "../lib/compile";
import { useBuildMaintenance, type BuildMaintenance } from "./useBuildMaintenance";

const mocks = vi.hoisted(() => ({ dryRunClean: vi.fn() }));
vi.mock("../lib/buildMaintenance", () => ({
  applyClean: vi.fn(),
  cleanTmpBuild: vi.fn(),
  dryRunClean: mocks.dryRunClean,
  reindexBuild: vi.fn(),
}));
vi.mock("../components/ui/toast", () => ({ toast: vi.fn() }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let api!: BuildMaintenance;
function Probe() {
  api = useBuildMaintenance({ rebuildModule: vi.fn(), rebuildAll: vi.fn() });
  return null;
}
const report = (module: string): CleanReport => ({
  module, outputs: [], removed: module === "A" ? 1 : 2, files: [], failed: [], unknown: [],
  unknownCount: 0, dirsRemoved: 0, hadManifest: true, svnDetected: false, manifestRemoved: true, notes: [],
});
const deferred = () => {
  let resolve!: (value: CleanReport[]) => void;
  const promise = new Promise<CleanReport[]>((r) => { resolve = r; });
  return { promise, resolve };
};

beforeEach(() => {
  mocks.dryRunClean.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("旧 scope 的 dry-run 后返回不能覆盖最新确认框", async () => {
  const a = deferred();
  const b = deferred();
  mocks.dryRunClean.mockImplementation((path?: string) => path === "A" ? a.promise : b.promise);
  await act(async () => root.render(<Probe />));
  await act(async () => { void api.askClean("A", "A"); });
  await act(async () => { void api.askRebuild("B", "B"); });
  await act(async () => { b.resolve([report("B")]); await b.promise; });
  expect(api.pending?.title).toContain("B");
  await act(async () => { a.resolve([report("A")]); await a.promise; });
  expect(api.pending?.title).toContain("B");
});

it("同一 scope 连点两次时只有最后一次 dry-run 能写入", async () => {
  const first = deferred();
  const second = deferred();
  mocks.dryRunClean.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  await act(async () => root.render(<Probe />));
  await act(async () => { void api.askClean("A", "A"); });
  await act(async () => { void api.askClean("A", "A"); });
  await act(async () => { second.resolve([{ ...report("A"), removed: 2 }]); await second.promise; });
  expect(api.pending?.description).toContain("2 个 class");
  await act(async () => { first.resolve([{ ...report("A"), removed: 1 }]); await first.promise; });
  expect(api.pending?.description).toContain("2 个 class");
});
