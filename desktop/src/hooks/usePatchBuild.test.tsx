// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { usePatchBuild } from "./usePatchBuild";
const mocks = vi.hoisted(() => ({ toast: vi.fn(), build: vi.fn(), invalidate: vi.fn() }));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: mocks.invalidate }) }));
vi.mock("../components/ui/toast", () => ({ toast: mocks.toast }));
vi.mock("../lib/tauri", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("../lib/operations", () => ({ operationActive: () => false, getOperations: () => [], cancelOperation: vi.fn() }));
vi.mock("../lib/reqActions", () => ({ notePackaged: vi.fn() }));
vi.mock("../lib/patch", async (original) => ({ ...await original<object>(), patchBuild: mocks.build }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let latest: ReturnType<typeof usePatchBuild>;
function Probe({ dir }: { dir: string | null }) { latest = usePatchBuild(dir); return null; }
it("无效的出包输入不调后端、不弹全局错误；有效输入仍显示真实结果", async () => {
  mocks.build.mockReset(); mocks.toast.mockReset();
  const host = document.createElement("div"), root = createRoot(host);
  try {
    await act(async () => root.render(<Probe dir={null}/>));
    await act(async () => { await latest.doBuild([]); });
    await act(async () => latest.setDesc("库存改造"));
    await act(async () => { await latest.doBuild(["A.java"]); });
    await act(async () => root.render(<Probe dir="D:/out"/>));
    await act(async () => { await latest.doBuild([]); });
    expect(mocks.toast).not.toHaveBeenCalled(); expect(mocks.build).not.toHaveBeenCalled();
    const result = { zipPath: "D:/out/patch.zip", entries: 2 };
    mocks.build.mockResolvedValue(result);
    await act(async () => { await latest.doBuild(["A.java"]); });
    expect(latest.result).toEqual({ ...result, description: "库存改造" });
    expect(latest.building).toBe(false);
    await act(async () => latest.setDesc("下一次打包"));
    expect(latest.result?.description).toBe("库存改造");
    expect(mocks.build).toHaveBeenCalledWith(expect.objectContaining({ files: ["A.java"], desc: "库存改造", outDir: "D:/out" }));
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining("2 个 zip 条目"), "success");
  } finally { await act(async () => root.unmount()); }
});
