// @vitest-environment jsdom
import { act, useContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  infoError: new Error("info 命令失败") as Error | null,
  statusError: new Error("status 命令失败") as Error | null,
  invalidate: vi.fn(),
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: mocks.invalidate }),
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => queryKey[0] === "svn-info"
    ? { data: undefined, error: mocks.infoError, isError: !!mocks.infoError, isFetching: false, refetch: vi.fn() }
    : { data: undefined, error: mocks.statusError, isError: !!mocks.statusError, isFetching: false, refetch: vi.fn() },
}));
vi.mock("../../lib/localSaves", () => ({ onLocalSave: () => () => undefined }));
vi.mock("../../lib/externalJavaChanges", () => ({ onExternalJavaChanged: () => () => undefined }));
vi.mock("../../lib/reviewMarks", () => ({ initReviewMarks: vi.fn(), syncReviewMarks: vi.fn() }));
vi.mock("../../lib/svnWrite", () => ({ getSvnWrite: () => false }));
vi.mock("../../lib/svn", () => ({ svnInfo: vi.fn(), svnStatus: vi.fn() }));
vi.mock("../../lib/treeFilter", () => ({ TOGGLE_CHANGES_EVENT: "toggle" }));

import { TreeSvnProvider } from "./TreeSvnProvider";
import { TreeSvnContext } from "./TreeSvnContext";

function Summary() {
  return useContext(TreeSvnContext).summary;
}
let root: Root, host: HTMLDivElement;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.infoError = new Error("info 命令失败");
  mocks.statusError = new Error("status 命令失败");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it.each(["info", "status"])("%s 读取失败显示失败原因和重试，不永久停留在扫描中", source => {
  mocks.infoError = source === "info" ? new Error("info 命令失败") : null;
  mocks.statusError = source === "status" ? new Error("status 命令失败") : null;
  act(() => root.render(<TreeSvnProvider root="C:/work"><Summary /></TreeSvnProvider>));
  expect(host.textContent).toContain("SVN · 读取失败");
  expect(host.textContent).not.toContain("正在扫描");
  expect(host.querySelector('[data-tone="bad"]')).not.toBeNull();
  expect(host.querySelector("button")?.textContent).toBe("重试");
});
