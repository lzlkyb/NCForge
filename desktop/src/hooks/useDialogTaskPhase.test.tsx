// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useDialogTaskPhase } from "./useDialogTaskPhase";
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it("只读阶段可退出并使旧回复失效，写入阶段须等待回执且不可重复开始", async () => {
  let api!: ReturnType<typeof useDialogTaskPhase>;
  function Probe({ scope }: { scope: string }) { api = useDialogTaskPhase(scope); return null; }
  const root = createRoot(document.createElement("div")), close = vi.fn();
  try {
    await act(async () => root.render(<Probe scope="first" />));
    let ticket!: number | null;
    await act(async () => { ticket = api.begin("read"); });
    expect(api.busy).toBe(true); expect(api.begin("read")).toBeNull();
    await act(async () => api.close(close));
    expect(close).toHaveBeenCalledOnce(); expect(api.current(ticket!)).toBe(false);
    await act(async () => { api.finish(ticket!); });
    expect(api.busy).toBe(false);
    await act(async () => { ticket = api.begin("read"); });
    await act(async () => api.write(ticket!));
    expect(api.writing).toBe(true);
    await act(async () => api.close(close));
    expect(close).toHaveBeenCalledOnce();
    await act(async () => api.finish(ticket!));
    expect(api.busy).toBe(false);
    await act(async () => { ticket = api.begin("read"); });
    await act(async () => root.render(<Probe scope="second" />));
    expect(api.current(ticket!)).toBe(false); expect(api.busy).toBe(false);
  } finally { await act(async () => root.unmount()); }
});
