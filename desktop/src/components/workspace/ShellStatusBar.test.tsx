// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShellStatusBar } from "./ShellStatusBar";
import type { TabMeta } from "../../lib/workspaceSession";
vi.mock("../../lib/editorStore", () => ({ getModel: () => ({ getLanguageId: () => "java" }) }));
vi.mock("../../lib/cursorStore", () => ({ useCursor: () => ({ line: 23, column: 4 }) }));
vi.mock("./LangBadge", () => ({ LangBadge: () => null }));
vi.mock("./ServiceStatusButton", () => ({ ServiceStatusButton: () => null }));
vi.mock("./HotswapStatusChip", () => ({ HotswapStatusChip: () => null }));
vi.mock("./StatusContributions", () => ({ StatusContributions: () => null }));
vi.mock("../ui/OperationStatus", () => ({ OperationStatus: () => null }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

const active: TabMeta = {
  path: "C:/work/aier/EyePortal/avis/src/InvoicePanel.java",
  name: "InvoicePanel.java",
  dirty: false,
  readOnly: false,
  readOnlyReason: null,
  encoding: "UTF-8",
  eol: "LF",
  eolChanged: false,
  hasBom: false,
  lines: 100,
  bytes: 4096,
  mtimeMs: 1,
};

const render = (owner: { name: string; path: string } | null, tool = "files") =>
  act(() =>
    root.render(
      <ShellStatusBar
        root="C:/work/aier/newar"
        active={active}
        mark={undefined}
        saving={false}
        panelOpen={false}
        onTogglePanel={vi.fn()}
        activeTool={tool}
        owner={owner}
      />,
    ),
  );

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("状态栏 owner chip", () => {
  it("活动文件在别工程根下时摆出所属工程，title 是工程根完整路径", async () => {
    await render({ name: "EyePortal", path: "C:/work/aier/EyePortal" });
    const chip = host.querySelector<HTMLSpanElement>(".wb-status-owner")!;
    expect(chip.textContent).toBe("EyePortal");
    expect(chip.title).toBe("C:/work/aier/EyePortal");
    // 摆在路径前面：先知道在看哪个工程，再看文件
    expect(chip.compareDocumentPosition(host.querySelector(".wb-status-path")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("就是范围工程（或没命中）时不摆：范围只在树标题栏说明行表达", async () => {
    await render(null);
    expect(host.querySelector(".wb-status-owner")).toBeNull();
    expect(host.querySelector(".wb-status-path")).toBeTruthy();
  });

  it("tool 模式不显示：工具页没有活动文件", async () => {
    await render({ name: "EyePortal", path: "C:/work/aier/EyePortal" }, "db");
    expect(host.querySelector(".wb-status-owner")).toBeNull();
  });
});
