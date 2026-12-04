// @vitest-environment jsdom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspacePageMotion } from "./WorkspacePageMotion";
import { applyMotionPreference } from "../../lib/motionPreference";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const originalAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");
const originalTransition = Object.getOwnPropertyDescriptor(document, "startViewTransition");
const animation = { finished: Promise.resolve(), cancel: vi.fn() };
// finished 立刻 resolve 的 mock 会在微任务里把遮罩摘掉，所以「挂在谁身上」只能在
// animate 被调用的那一刻读，事后再问 parentElement 永远是 null。
let veilHost: HTMLElement | null = null;
const animate = vi.fn(function (this: HTMLElement) {
  veilHost = this.parentElement;
  return animation;
});
let host: HTMLDivElement;
let root: Root;
function Page({ page, ready = true }: { page: string; ready?: boolean }) {
  const target = useRef<HTMLDivElement>(null);
  return <><div ref={target}>
    {/* 真机里两面都在 .wb-content-frame 之内；热切换的遮罩挂在这一层，
        才能同时盖住侧栏宽度与工具栏高度的变化。 */}
    <div className="wb-content-frame">
      <div id="wb-code-surface" hidden={page !== "files"}><div className="wb-tabs">Source.java</div><textarea defaultValue="draft" /></div>
      <div id="wb-document-surface" hidden={page === "files"}>
        {!ready ? <div data-workspace-skeleton={page} data-loading-region="document" />
          : page === "db" ? <><div className="dbx-doctabs" /><div className="dbx-editor" /></>
          : <div className="lg-page" />}
      </div>
    </div>
  </div><WorkspacePageMotion page={page} target={target} /></>;
}
beforeEach(() => {
  vi.clearAllMocks();
  veilHost = null;
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false })));
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
  Object.defineProperty(document, "startViewTransition", { configurable: true, value: undefined });
  host = document.createElement("div"); document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount()); host.remove();
  if (originalAnimate) Object.defineProperty(HTMLElement.prototype, "animate", originalAnimate);
  else Reflect.deleteProperty(HTMLElement.prototype, "animate");
  if (originalTransition) Object.defineProperty(document, "startViewTransition", originalTransition);
  else Reflect.deleteProperty(document, "startViewTransition");
  delete document.documentElement.dataset.motion;
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe("工作台页面过渡", () => {
  it("应用内减少动效会中断当前过渡并保留草稿", () => {
    act(() => root.render(<Page page="files" />));
    const input = host.querySelector("textarea")!;
    input.value = "still editing";
    act(() => root.render(<Page page="db" />));
    act(() => applyMotionPreference("reduce"));
    expect(animation.cancel).toHaveBeenCalledOnce();
    act(() => root.render(<Page page="logs" />));
    expect(animate).toHaveBeenCalledOnce();
    expect(host.querySelector("textarea")).toBe(input);
    expect(input.value).toBe("still editing");
  });
  it("连续切页只在内容框加一层遮罩，编辑器立即可读并保留草稿", () => {
    act(() => root.render(<Page page="files" />));
    const input = host.querySelector("textarea")!;
    input.value = "unsaved code";
    expect(animate).not.toHaveBeenCalled();
    act(() => root.render(<Page page="logs" />));
    // 热切换：不透明底色起 → 停两帧让重排落定 → 140ms 淡出。
    expect(animate).toHaveBeenCalledWith([{ opacity: 1 }, { opacity: 0 }], { duration: 140, easing: expect.any(String), fill: "both", delay: 32 });
    const veil = animate.mock.contexts[0] as HTMLDivElement;
    expect(veil.className).toBe("wb-page-veil");
    expect(veilHost).toBe(host.querySelector(".wb-content-frame"));
    expect(host.querySelectorAll(".wb-page-veil")).toHaveLength(1);
    act(() => root.render(<Page page="db" />));
    expect(animation.cancel).toHaveBeenCalledTimes(1);
    expect(animate).toHaveBeenCalledTimes(2);
    // 旧遮罩必须同步撤掉，不能两层叠着把新画面又压暗一次
    expect(host.querySelectorAll(".wb-page-veil")).toHaveLength(1);
    expect(host.querySelector("textarea")).toBe(input);
    expect(input.value).toBe("unsaved code");
  });
  it("文件页回到代码面，遮罩挂在内容框上", () => {
    act(() => root.render(<Page page="db" />));
    act(() => root.render(<Page page="files" />));
    expect(veilHost).toBe(host.querySelector(".wb-content-frame"));
  });
  it("新引擎同样使用即时内容淡入，导航不请求截图", () => {
    const capture = vi.fn(); Object.defineProperty(document, "startViewTransition", { configurable: true, value: capture });
    act(() => root.render(<Page page="db" />));
    act(() => root.render(<Page page="logs" />));
    expect(animate).toHaveBeenCalledOnce();expect(capture).not.toHaveBeenCalled();
  });
  it("减少动态效果时保留内容，跳过淡入", () => {
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true })));
    act(() => root.render(<Page page="files" />));
    act(() => root.render(<Page page="db" />));
    expect(animate).not.toHaveBeenCalled();
    expect(host.querySelector("textarea")?.value).toBe("draft");
  });
  it("首次进入等骨架换成真实内容后才播，且每次导航只播一次", async () => {
    await act(async () => root.render(<Page page="files" />));
    await act(async () => root.render(<Page page="db" ready={false} />));
    expect(animate).not.toHaveBeenCalled();
    await act(async () => root.render(<Page page="db" />));
    expect(animate).toHaveBeenCalledOnce();
    // 冷路由仍只盖面、从半透明起：满遮盖会把骨架一起抹成纯色。
    expect(veilHost).toBe(host.querySelector("#wb-document-surface"));
    expect(animate).toHaveBeenCalledWith([{ opacity: .62 }, { opacity: 0 }], { duration: 140, easing: expect.any(String), fill: "both" });
    await act(async () => { host.querySelector('.dbx-editor')!.append('result'); });
    expect(animate).toHaveBeenCalledOnce();
  });
});
