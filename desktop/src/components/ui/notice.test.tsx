// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { InlineNotice } from "./notice";
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it("建议可由调用方明确关闭，默认错误仍无隐藏入口",()=>{
  const host=document.createElement("div"),root=createRoot(host),close=vi.fn();
  try {
    act(()=>root.render(<InlineNotice onDismiss={close}>建议</InlineNotice>));
    act(()=>host.querySelector("button")!.click());expect(close).toHaveBeenCalledOnce();
    act(()=>root.render(<InlineNotice variant="error">请修正字段</InlineNotice>));
    expect(host.querySelector("button")).toBeNull();expect(host.querySelector('[role="alert"]')?.textContent).toContain("请修正字段");
  } finally {act(()=>root.unmount());}
});
