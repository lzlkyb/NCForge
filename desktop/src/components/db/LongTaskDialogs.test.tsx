// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StructDiffDialog } from "./StructDiffDialog";
import { TransferRowsDialog } from "./TransferRowsDialog";
const mocks = vi.hoisted(() => ({ run: vi.fn(), loadPlan: vi.fn(), stop: vi.fn() }));
vi.mock("../ui/Modal", () => ({ Modal: ({ children, onClose }: { children: ReactNode; onClose: () => void }) => <section><button aria-label="模拟 Escape" onClick={onClose}>Escape</button>{children}</section> }));
vi.mock("./ConnPicker", () => ({ ConnPicker: () => null }));
vi.mock("./StructDiffResult", () => ({ StructDiffResult: () => null }));
vi.mock("./TransferPlanView", () => ({ TransferPlanView: () => null }));
vi.mock("../../lib/dbStore", () => ({ useConnRt: () => ({ currentSchema: "SRC" }), connOf: () => ({ name: "测试连接" }) }));
vi.mock("../../hooks/useStructDiff", () => ({ useStructDiff: () => ({ rightConn: "dst", owner: "DST", other: "TARGET", busy: true, err: null, res: null, patch: vi.fn(), pick: vi.fn(), run: mocks.run }) }));
vi.mock("../../hooks/useTransferRows", () => ({ useTransferRows: () => ({
  form: { rightConn: "dst", owner: "DST", other: "TARGET", mode: "append", filter: "", plan: null },
  run: { busy: { rows: 400, canceling: false, progressKnown: false }, preparing: false, planning: false, out: null, err: null },
  ready: false, blocker: null, sameTarget: false, patch: vi.fn(), pick: vi.fn(), loadPlan: mocks.loadPlan, start: vi.fn(), stop: mocks.stop,
}) }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement;
beforeEach(() => { vi.clearAllMocks(); host = document.createElement("div"); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); });
it("只读对比可以转到后台或 Escape 退出；中文输入确认键不触发对比", async () => {
  const close = vi.fn();
  await act(async () => root.render(<StructDiffDialog connId="src" table="SOURCE" onClose={close} />));
  const background = [...host.querySelectorAll("button")].find(b => b.textContent === "转到后台")!;
  expect(background.disabled).toBe(false);
  await act(async () => background.click()); expect(close).toHaveBeenCalledTimes(1);
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="模拟 Escape"]')!.click());
  expect(close).toHaveBeenCalledTimes(2);
  await act(async () => host.querySelector('[aria-label="右侧表名"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true })));
  expect(mocks.run).not.toHaveBeenCalled();
});
it("搬运离开视图与停止是独立动作；监听失败明确显示进度未知", async () => {
  const close = vi.fn();
  await act(async () => root.render(<TransferRowsDialog connId="src" table="SOURCE" onClose={close} />));
  expect(host.textContent).toContain("实时进度不可用"); expect(host.textContent).not.toContain("已确认写入 400");
  const button = (text: string) => [...host.querySelectorAll("button")].find(b => b.textContent === text)!;
  await act(async () => button("转到后台").click());
  expect(close).toHaveBeenCalledOnce(); expect(mocks.stop).not.toHaveBeenCalled();
  await act(async () => button("停止搬运").click()); expect(mocks.stop).toHaveBeenCalledOnce();
  await act(async () => host.querySelector('[aria-label="目标表名"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true })));
  expect(mocks.loadPlan).not.toHaveBeenCalled();
});
