// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getLinkedFileIndex } from "../../lib/fileIndex";
import { libraryUri } from "../../lib/libraryFiles";
import { listNcHome, type NcHomeDirectory } from "../../lib/nchomeBrowse";
import { requestOpenFile } from "../../lib/openFileRequest";
import { openPalette } from "../../lib/paletteStore";
import { getSettingsRequest, clearSettingsRequest } from "../../lib/settingsJump";
import { NcHomeTree } from "./NcHomeTree";

vi.mock("../../lib/nchomeBrowse", () => ({ listNcHome: vi.fn(), readNcHomeFile: vi.fn() }));
vi.mock("../../lib/server", () => ({ ncHomeProbe: vi.fn() }));
vi.mock("../../lib/fileIndex", async (original) => ({ ...await original<typeof import("../../lib/fileIndex")>(), getLinkedFileIndex: vi.fn() }));
vi.mock("../../lib/openFileRequest", () => ({ requestOpenFile: vi.fn() }));
vi.mock("../../lib/paletteStore", () => ({ openPalette: vi.fn() }));

const WORKSPACE = "D:\\work\\nc-purchase";
const SOURCE = "D:\\installs\\NC65-TEST";
const NEXT = "D:\\installs\\NC65-DEV";
const list = vi.mocked(listNcHome);
const openFile = vi.fn(async () => true);

let client: QueryClient;
let container: HTMLElement;
let reactRoot: Root;

function Explorer({ workspaceRoot, activePath }: { workspaceRoot: string; activePath: string | null }) {
  const [open, setOpen] = useState(false);
  return <NcHomeTree workspaceRoot={workspaceRoot} activePath={activePath} open={open}
    onToggle={() => setOpen(value => !value)} onOpen={openFile} />;
}

const render = (workspaceRoot = WORKSPACE, activePath: string | null = null) => act(async () => {
  reactRoot.render(<QueryClientProvider client={client}><Explorer workspaceRoot={workspaceRoot} activePath={activePath} /></QueryClientProvider>);
});
const row = (name: string) => [...container.querySelectorAll<HTMLButtonElement>(".wb-row")]
  .find(el => el.querySelector(".wb-row-name")?.textContent === name);
const flushQuery = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const waitFor = (assert: () => void) => vi.waitFor(async () => { await flushQuery(); assert(); });

beforeEach(() => {
  vi.resetAllMocks();
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  client = new QueryClient();
  container = document.createElement("div");
  document.body.append(container);
  reactRoot = createRoot(container);
});

afterEach(async () => {
  await act(async () => reactRoot.unmount());
  client.clear();
  clearSettingsRequest();
  container.remove();
});

it("loads only open directories and opens native library URIs for ordinary files", async () => {
  list.mockImplementation(async (_workspace, _source, directory) => ({ source: SOURCE, entries: directory === ""
    ? [{ name: "modules", kind: "directory" }, { name: "nclogs", kind: "directory" }, { name: "linked", kind: "blocked" }]
    : [{ name: "同名 #1.class", kind: "file" }] }));
  await render();
  expect(row("NCHOME")?.getAttribute("aria-expanded")).toBe("false");
  expect(list).not.toHaveBeenCalled();
  await act(async () => row("NCHOME")!.click());
  await waitFor(() => expect(row("modules")).toBeDefined());
  expect(container.querySelector("code")?.textContent).toBe(SOURCE);
  expect(list.mock.calls).toEqual([[WORKSPACE, null, ""]]);
  const blocked = row("linked")!;
  expect(blocked.disabled).toBe(true);
  expect(blocked.textContent).toContain("已阻断");
  blocked.click();
  expect(openFile).not.toHaveBeenCalled();
  await act(async () => row("modules")!.click());
  await waitFor(() => expect(row("同名 #1.class")).toBeDefined());
  expect(list.mock.calls).toEqual([[WORKSPACE, null, ""], [WORKSPACE, SOURCE, "modules"]]);
  const uri = libraryUri({ source: SOURCE, entry: "modules/同名 #1.class", archive: false, ncHomeWorkspace: WORKSPACE });
  await act(async () => row("同名 #1.class")!.click());
  expect(openFile).toHaveBeenCalledExactlyOnceWith(uri);
  await render(WORKSPACE, uri);
  expect(row("同名 #1.class")?.getAttribute("aria-current")).toBe("true");
});

it("offers the existing NC environment settings and can retry a failed listing", async () => {
  list.mockRejectedValueOnce(new Error("目录不可读")).mockResolvedValueOnce({ source: SOURCE, entries: [] });
  await render();
  await act(async () => row("NCHOME")!.click());
  await waitFor(() => expect(container.textContent).toContain("无法读取目录"));
  const target = container.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
  target.focus();
  await act(async () => target.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
  const settings = document.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
  expect(document.activeElement).toBe(settings);
  await act(async () => settings.click());
  expect(getSettingsRequest()?.section).toBe("NC 环境");
  await act(async () => [...container.querySelectorAll("button")].find(el => el.textContent === "重试")!.click());
  await waitFor(() => expect(container.textContent).toContain("空目录"));
  expect(list).toHaveBeenCalledTimes(2);
});

it("discards an in-flight child from an old configuration and reloads for a different workspace", async () => {
  let source = SOURCE;
  let resolveOld!: (value: NcHomeDirectory) => void;
  list.mockImplementation((workspace, _, directory) => directory === "modules"
    ? new Promise(resolve => { resolveOld = resolve; })
    : Promise.resolve({ source, entries: [{ name: workspace !== WORKSPACE ? "other.txt" : source === SOURCE ? "modules" : "nclogs", kind: source === SOURCE ? "directory" : "file" }] }));
  await render();
  await act(async () => row("NCHOME")!.click());
  await waitFor(() => expect(row("modules")).toBeDefined());
  await act(async () => row("modules")!.click());
  expect(list).toHaveBeenLastCalledWith(WORKSPACE, SOURCE, "modules");
  source = NEXT;
  await act(async () => { client.setQueryData(["nc-home"], { root: NEXT }); });
  await waitFor(() => expect(row("nclogs")).toBeDefined());
  await act(async () => resolveOld({ source: SOURCE, entries: [{ name: "stale.class", kind: "file" }] }));
  expect(row("stale.class")).toBeUndefined();
  expect(row("modules")).toBeUndefined();
  const other = "D:\\work\\other";
  await render(other);
  await waitFor(() => expect(row("other.txt")).toBeDefined());
  expect(list).toHaveBeenLastCalledWith(other, null, "");
  expect(row("nclogs")).toBeUndefined();
});

it("uses the current project file index for same-name sources and the existing log page for NC logs", async () => {
  list.mockResolvedValue({ source: SOURCE, entries: [] });
  const uri = (entry: string) => libraryUri({ source: SOURCE, entry, archive: false, ncHomeWorkspace: WORKSPACE });
  const getIndex = vi.mocked(getLinkedFileIndex);
  getIndex.mockResolvedValueOnce({ files: ["src/OrderService.java", "src/Other.java"], truncated: false })
    .mockResolvedValueOnce({ files: ["src/OrderService.java", "other/OrderService.java"], truncated: false });
  await render(WORKSPACE, uri("modules/po/classes/OrderService$Task.class"));
  await act(async () => row("NCHOME")!.click());
  await waitFor(() => expect(row("定位同名源码")).toBeDefined());
  await act(async () => row("定位同名源码")!.click());
  expect(getIndex).toHaveBeenCalledWith(WORKSPACE);
  expect(requestOpenFile).toHaveBeenCalledExactlyOnceWith({ path: `${WORKSPACE}\\src\\OrderService.java` });
  await act(async () => row("定位同名源码")!.click());
  expect(openPalette).toHaveBeenCalledExactlyOnceWith("file", "OrderService.java");
  await render(WORKSPACE, uri("nclogs/nc-log.log"));
  expect(row("定位同名源码")).toBeUndefined();
  const navigate = vi.fn();
  window.addEventListener("ncforge-navigate", navigate, { once: true });
  await act(async () => row("打开日志跟随")!.click());
  expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ detail: "logs" }));
});
