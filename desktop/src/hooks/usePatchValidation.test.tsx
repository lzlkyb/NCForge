// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { usePatchValidation } from "./usePatchValidation";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let latest: ReturnType<typeof usePatchValidation>;
function Probe({ desc, dir, count }: { desc: string; dir: string; count: number }) {
  latest = usePatchValidation(desc, dir, count);
  return <><input ref={latest.descRef} aria-label="描述"/><input ref={latest.dirRef} aria-label="目录"/><div ref={latest.filesRef} tabIndex={-1}/></>;
}
it("提交前安静，提交后就地报错并按顺序聚焦；修正立即清除", async () => {
  const host = document.createElement("div"), root = createRoot(host); document.body.append(host);
  try {
    await act(async () => root.render(<Probe desc="" dir="" count={0}/>));
    expect(latest.errors).toEqual({});
    await act(async () => { expect(latest.validate()).toBe(false); });
    expect(latest.errors.desc).toContain("改动描述");
    expect(document.activeElement).toBe(latest.descRef.current);
    await act(async () => root.render(<Probe desc="库存改造" dir="" count={0}/>));
    expect(latest.errors.desc).toBeUndefined();
    await act(async () => { expect(latest.validate()).toBe(false); });
    expect(document.activeElement).toBe(latest.dirRef.current);
    await act(async () => root.render(<Probe desc="库存改造" dir="D:/out" count={0}/>));
    expect(latest.errors.dir).toBeUndefined();
    await act(async () => { expect(latest.validate()).toBe(false); });
    expect(document.activeElement).toBe(latest.filesRef.current);
    await act(async () => root.render(<Probe desc="库存改造" dir="D:/out" count={1}/>));
    expect(latest.errors).toEqual({});
    await act(async () => { expect(latest.validate()).toBe(true); });
  } finally { await act(async () => root.unmount()); host.remove(); }
});
