// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ToastProvider, toast } from "./toast";
vi.mock("../../hooks/useAutoAnimateRM", () => ({ useAutoAnimateRM: () => ({ current: null }) }));
vi.mock("../../hooks/usePresence", () => ({ usePresence: (open: boolean) => ({ mounted: open, entered: open }) }));
vi.mock("../../lib/appVisibility", () => ({ useAppHidden: () => false }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it("单条错误在卡内提供原文与复制反馈，剪贴板不可用时仍可展开手动复制", async () => {
  const copy = vi.fn().mockRejectedValueOnce(new Error("access denied")).mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copy } });
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ToastProvider>内容</ToastProvider>));
    await act(async () => toast.error("查询失败", { raw: "ORA-12345" }));
    const card = container.querySelector<HTMLElement>(".toast")!;
    const details = card.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(details.querySelector("pre")?.textContent).toBe("ORA-12345");
    expect(container.textContent).not.toContain("查看错误");
    const control = card.querySelector<HTMLButtonElement>(".ui-toast-tool")!;
    await act(async () => control.click());
    expect(card.querySelector('[role="status"]')?.textContent).toContain("剪贴板不可用");
    await act(async () => control.click());
    expect(copy).toHaveBeenLastCalledWith("查询失败\n--- raw ---\nORA-12345");
    expect(card.querySelector('[role="status"]')?.textContent).toContain("已复制 1 条错误");
    expect(container.querySelectorAll(".toast")).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
  }
});
it("错误优先展示且有保留上限，报告溢出与折叠数量", async () => {
  const copy = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copy } });
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ToastProvider>内容</ToastProvider>));
    await act(async () => {
      for (let i = 0; i < 6; i++) toast(`错误-${i}`, "error");
      for (let i = 0; i < 47; i++) toast(`完成-${i}`, "success");
    });
    expect(container.querySelectorAll(".toast")).toHaveLength(4);
    expect(container.textContent).toContain("另有 3 条通知超出保留上限");
    expect(container.textContent).toContain("2 条错误已折叠");
    const button = (label: string) => [...container.querySelectorAll("button")].find(b => b.textContent?.includes(label))!;
    await act(async () => button("复制全部错误（6）").click());
    expect(copy).toHaveBeenCalledWith(Array.from({length: 6}, (_, i) => `错误-${i}`).join("\n"));
    expect(container.querySelector(".ui-toast-tools")?.textContent).toContain("已复制 6 条错误");
    await act(async () => button("查看错误（6）").click());
    expect(container.querySelectorAll(".toast")).toHaveLength(6);
    expect(container.textContent).toContain("错误-0");
    expect(container.textContent).not.toContain("条错误已折叠");
    await act(async () => container.querySelector<HTMLButtonElement>('.toast button[aria-label="关闭"]')!.click());
    expect(container.textContent).toContain("复制全部错误（5）");
    expect(container.textContent).not.toContain("已复制 6 条错误");
  } finally {
    await act(async () => root.unmount()); container.remove();
  }
});
it("12 条错误全部保留，复制包含 raw，不按第 8 条截断", async () => {
  const copy = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copy } });
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ToastProvider>内容</ToastProvider>));
    await act(async () => { for (let i = 0; i < 12; i++) toast.error(`错误-${i}`, { raw: `raw-${i}` }); });
    expect(container.querySelectorAll(".toast")).toHaveLength(4);
    const button = (label: string) => [...container.querySelectorAll("button")].find(b => b.textContent?.includes(label))!;
    await act(async () => button("复制全部错误（12）").click());
    expect(copy).toHaveBeenCalledWith(Array.from({ length: 12 }, (_, i) => `错误-${i}\n--- raw ---\nraw-${i}`).join("\n"));
    await act(async () => button("查看错误（12）").click());
    expect(container.querySelectorAll(".toast")).toHaveLength(12);
    expect(container.textContent).toContain("错误-0");
    expect(container.textContent).toContain("错误-11");
    expect(container.textContent).not.toContain("超出保留上限");
  } finally {
    await act(async () => root.unmount()); container.remove();
  }
});

it("错误历史达到 50 条上限后明示溢出，最早超出的错误不再展示", async () => {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ToastProvider>内容</ToastProvider>));
    await act(async () => { for (let i = 0; i < 60; i++) toast.error(`错误-${i}`); });
    expect(container.querySelectorAll(".toast")).toHaveLength(4);
    await act(async () => [...container.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.includes("查看错误（50）"))!.click());
    expect(container.querySelectorAll(".toast")).toHaveLength(50);
    expect(container.textContent).toContain("另有 10 条通知超出保留上限");
    expect(container.textContent).toContain("错误-10");
    expect(container.textContent).not.toContain("错误-9");
  } finally {
    await act(async () => root.unmount()); container.remove();
  }
});

it("按事件 key 去重，保留相同文案的不同原始错误与动作", async () => {
  const first = vi.fn(), second = vi.fn();
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ToastProvider>内容</ToastProvider>));
    await act(async () => {
      toast.error("失败", { key: "job", raw: "first" });
      toast.error("失败", { key: "job", raw: "newest" });
      toast.error("失败", { raw: "other" });
      toast("已关闭", "info", { action: { label: "撤销", onClick: first } });
      toast("已关闭", "info", { action: { label: "撤销", onClick: second } });
    });
    expect(container.querySelectorAll(".toast")).toHaveLength(4);
    expect(container.querySelector('[role="alert"]')?.textContent).not.toContain("first");
    const undo = [...container.querySelectorAll<HTMLButtonElement>(".toast button")].filter(b => b.textContent === "撤销");
    await act(async () => undo[0].click());
    expect(first).toHaveBeenCalledOnce();
    expect(second).not.toHaveBeenCalled();
    expect(container.querySelectorAll(".toast")).toHaveLength(3);
  } finally {
    await act(async () => root.unmount()); container.remove();
  }
});

it("没有事件 key 的相同文案不互相去重", async () => {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ToastProvider>内容</ToastProvider>));
    await act(async () => { toast.error("相同错误"); toast.error("相同错误"); });
    expect(container.querySelectorAll(".toast")).toHaveLength(2);
  } finally {
    await act(async () => root.unmount()); container.remove();
  }
});

it("通知各自只播报一次：错误 alert，其余 status，容器不重复播报", async () => {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ToastProvider>内容</ToastProvider>));
    await act(async () => { toast.error("错误"); toast("提示", "info"); });
    const region = container.querySelector('[aria-label="通知"]')!;
    expect(region.hasAttribute("aria-live")).toBe(false);
    expect(region.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(region.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(region.querySelector('[role="alert"]')?.textContent).toContain("错误");
    expect(region.querySelector('[role="status"]')?.textContent).toContain("提示");
  } finally {
    await act(async () => root.unmount()); container.remove();
  }
});

it("dismiss(key) 只收回同 key 的通知，其余保留", async () => {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ToastProvider>内容</ToastProvider>));
    await act(async () => {
      toast.error("热替换失败：X", { key: "hs" });
      toast.error("别的错误");
    });
    expect(container.querySelectorAll(".toast")).toHaveLength(2);
    await act(async () => toast.dismiss("hs"));
    expect(container.querySelectorAll(".toast")).toHaveLength(1);
    expect(container.textContent).toContain("别的错误");
    expect(container.textContent).not.toContain("热替换失败");
    await act(async () => toast.dismiss("不存在"));
    expect(container.querySelectorAll(".toast")).toHaveLength(1);
  } finally {
    await act(async () => root.unmount()); container.remove();
  }
});
it("带动作的 toast 点空白不关，点「撤销」才执行并退场", async () => {
  const run = vi.fn();
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ToastProvider>内容</ToastProvider>));
    await act(async () => { toast("已关闭「SQL 1」", "info", { action: { label: "撤销", onClick: run } }); });
    const card = container.querySelector<HTMLElement>(".toast")!;
    await act(async () => card.click());
    expect(run).not.toHaveBeenCalled();
    expect(container.querySelector(".toast")).not.toBeNull();
    const undo = [...card.querySelectorAll("button")].find((b) => b.textContent === "撤销")!;
    await act(async () => undo.click());
    expect(run).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".toast")).toBeNull();
  } finally {
    await act(async () => root.unmount()); container.remove();
  }
});
