// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  countFiles: vi.fn(),
  checkReferences: vi.fn(),
  deleteEntry: vi.fn(),
  toast: vi.fn(),
  errorToast: vi.fn(),
  setTree: vi.fn(),
}));
vi.mock("../../lib/workspace", () => ({
  countFiles: mocks.countFiles,
  deleteEntry: mocks.deleteEntry,
  baseName: (path: string) => path.split("\\").pop(),
  dirName: (path: string) => path.slice(0, path.lastIndexOf("\\")),
}));
vi.mock("../../lib/safeDelete", () => ({ checkReferences: mocks.checkReferences }));
vi.mock("../../lib/tabDirty", () => ({ isUnsaved: () => false }));
vi.mock("../../lib/errorToast", () => ({ errorToast: mocks.errorToast }));
vi.mock("../ui/toast", () => ({ toast: mocks.toast }));
vi.mock("../../lib/workspaceSession", () => ({
  getSession: () => ({ tabs: [] }),
  setTree: mocks.setTree,
}));
import { useTreeDelete } from "./useTreeDelete";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
};

let root: Root;
let host: HTMLDivElement;
let api: ReturnType<typeof useTreeDelete>;
const props = {
  root: "C:\\work",
  load: vi.fn(async () => {}),
  onDeleted: vi.fn(),
  openPaths: [],
  setSelected: vi.fn(),
};
function Harness() {
  api = useTreeDelete(props);
  return null;
}

beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<Harness />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("useTreeDelete 请求代次", () => {
  it("慢目录 A 的文件数不能覆盖快文件 B 的待删除项", async () => {
    const slow = deferred<number>();
    mocks.countFiles.mockImplementation((path: string) => path.endsWith("A") ? slow.promise : Promise.resolve(7));
    mocks.checkReferences.mockResolvedValue({ count: 0, samples: [], truncated: false });

    let pending!: Promise<void>;
    act(() => { pending = api.askDelete({ path: "C:\\work\\A", isDir: true }); });
    await act(async () => { await api.askDelete({ path: "C:\\work\\B.java", isDir: false }); });
    expect(api.pendingDelete?.path).toBe("C:\\work\\B.java");

    await act(async () => { slow.resolve(9); await pending; });
    expect(api.pendingDelete?.path).toBe("C:\\work\\B.java");
    expect(api.pendingDelete?.files).toBe(1);
  });

  it("文件 A 的慢引用检查不能替换文件 B 的待删除项", async () => {
    const slow = deferred<{ count: number; samples: string[]; truncated: boolean }>();
    mocks.checkReferences.mockImplementation((path: string) => path.endsWith("A.java") ? slow.promise : Promise.resolve({ count: 2, samples: ["B"], truncated: false }));

    let pending!: Promise<void>;
    act(() => { pending = api.askDelete({ path: "C:\\work\\A.java", isDir: false }); });
    await act(async () => { await api.askDelete({ path: "C:\\work\\B.java", isDir: false }); });
    expect(api.pendingDelete?.path).toBe("C:\\work\\B.java");

    await act(async () => { slow.resolve({ count: 99, samples: ["A"], truncated: false }); await pending; });
    expect(api.pendingDelete?.path).toBe("C:\\work\\B.java");
    expect(api.pendingDelete?.refs).toBe(2);
    expect(api.pendingDelete?.refSamples).toEqual(["B"]);
  });
});
