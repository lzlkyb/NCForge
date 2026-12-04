// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MetaOpDialog } from "../meta/MetaOpDialog";
import { GenerateDialog } from "./GenerateDialog";
import { RenameDialog } from "./RenameDialog";
import { RefactorWorkbenchHost } from "./RefactorWorkbenchHost";
const mocks = vi.hoisted(() => ({
  metaPreview: vi.fn(), metaSave: vi.fn(), source: vi.fn(), resolveSource: vi.fn(), applySource: vi.fn(), renamePlan: vi.fn(), renameApply: vi.fn(),
  refactorRequest: vi.fn(), prepare: vi.fn(), apply: vi.fn(), closeRefactor: vi.fn(),
  context: { path: "D:/ws/A.java", epoch: 1, modelVersion: 1 },
  model: { getValue: () => "class A {}", isDisposed: () => false },
}));
vi.mock("../ui/Modal", () => ({ Modal: ({ children, onClose, open = true }: { children: ReactNode; onClose: () => void; open?: boolean }) => open ? <section><button aria-label="模拟 Escape" onClick={onClose}>Escape</button>{children}</section> : null }));
vi.mock("../ui/dialog", () => ({ Dialog: ({ children, onClose }: { children: ReactNode; onClose: () => void }) => <section><button aria-label="模拟 Escape" onClick={onClose}>Escape</button>{children}</section>, DialogHeader: ({ children }: { children: ReactNode }) => <header>{children}</header>, DialogTitle: ({ children }: { children: ReactNode }) => <h3>{children}</h3> }));
vi.mock("../ui/TaskFeedback", () => ({ TaskFeedback: ({ active, label }: { active: boolean; label: string }) => active ? <p role="status">{label}</p> : null }));
vi.mock("../ui/toast", () => ({ toast: vi.fn() }));
vi.mock("../../lib/bmf", () => ({ bmfEditPreview: mocks.metaPreview, bmfEditSave: mocks.metaSave }));
vi.mock("../../lib/editorActions", () => ({ currentModel: () => mocks.model, currentSelection: () => ({ readOnly: false }), editorSnapshot: () => ({ text: "class A {}", line: 1, column: 1, isJava: true }), selectInEditor: vi.fn(), cursorAt: () => ({ line: 1, column: 1 }), wordAtCursor: () => "A" }));
vi.mock("../../lib/javaModel", () => ({ indentUnitOf: () => "  " }));
vi.mock("../../lib/javaGenerationModel", () => ({ javaGenerationModel: () => ({ kind: "class", name: "A", fields: [], methods: [], baseIndent: "", bodyEndOffset: 9 }) }));
vi.mock("../../lib/operations", () => ({ operationActive: () => false, trackOperation: (_spec: unknown, work: () => Promise<unknown>) => work() }));
vi.mock("../../lib/javaActions", () => ({ KINDS: { override: "override", implement: "implement" }, sourceActions: mocks.source, resolveSourceActionEdit: mocks.resolveSource, applySourceAction: mocks.applySource }));
vi.mock("../../lib/javaSourceEdits", () => ({ mergeJavaSourceEdits: () => ({ changes: {} }) }));
vi.mock("../../lib/workspace", () => ({ baseName: (path: string) => path.split("/").pop() }));
vi.mock("../../lib/renameSymbol", () => ({ planRename: mocks.renamePlan, applyRenamePlan: mocks.renameApply }));
vi.mock("../../lib/lang", () => ({ navigate: vi.fn() }));
vi.mock("../../lib/langConvert", () => ({ uriToPath: (path: string) => path }));
vi.mock("../../lib/refactorWorkbench", () => ({ useRefactorWorkbench: () => ({ kind: "moveType", context: mocks.context }), closeRefactorWorkbench: mocks.closeRefactor, refactorRequest: mocks.refactorRequest, prepareWorkbenchPlan: mocks.prepare, applyWorkbenchPlan: mocks.apply, REFACTOR_LABELS: { moveType: "移动类到包" } }));
vi.mock("./WorkbenchEditPreview", () => ({ WorkbenchEditPreview: () => null }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; };
let root: Root, host: HTMLDivElement;
const close = vi.fn(), saved = vi.fn();
const button = (text: string) => [...host.querySelectorAll("button")].find(b => b.textContent?.trim() === text)!;
beforeEach(() => {
  vi.clearAllMocks(); mocks.context = { path: "D:/ws/A.java", epoch: 1, modelVersion: 1 };
  mocks.resolveSource.mockReset().mockResolvedValue({ changes: {} });
  host = document.createElement("div"); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); });
const meta = () => <MetaOpDialog title="修改元数据" ariaLabel="修改元数据" path="D:/a.bmf" sha="hash" ops={[{ kind: "test" }] as never} valid onClose={close} onSaved={saved}><input /></MetaOpDialog>;

it("元数据只读预览可取消并丢弃晚返回，真正保存保留窗口等待回执", async () => {
  const preview = deferred<string>(); mocks.metaPreview.mockReturnValueOnce(preview.promise);
  await act(async () => root.render(meta()));
  await act(async () => button("预览 diff").click());
  expect(button("取消等待").disabled).toBe(false);
  await act(async () => button("取消等待").click()); expect(close).toHaveBeenCalledOnce();
  await act(async () => { preview.resolve("不应显示的旧预览"); await preview.promise; });
  expect(host.textContent).not.toContain("不应显示的旧预览");
  mocks.metaPreview.mockResolvedValueOnce("新预览");
  await act(async () => button("预览 diff").click());
  const write = deferred<{ changed: boolean }>(); mocks.metaSave.mockReturnValueOnce(write.promise);
  await act(async () => button("保存").click());
  expect(button("取消等待").disabled).toBe(true); expect(host.textContent).toContain("等待写入回执");
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="模拟 Escape"]')!.click()); expect(close).toHaveBeenCalledOnce();
  await act(async () => { write.resolve({ changed: true }); await write.promise; }); expect(saved).toHaveBeenCalledOnce();
});

it("生成方法清单可取消，晚返回不能重新显示清单或写入编辑器", async () => {
  const pending = deferred<unknown[]>(); mocks.source.mockReturnValueOnce(pending.promise);
  await act(async () => root.render(<GenerateDialog open onClose={close} />));
  await act(async () => button("覆盖父类方法…").click());
  await act(async () => button("取消等待").click()); expect(close).toHaveBeenCalledOnce();
  await act(async () => { pending.resolve([{ title: "过期父类方法" }]); await pending.promise; });
  expect(host.textContent).not.toContain("过期父类方法"); expect(mocks.applySource).not.toHaveBeenCalled();
});

it("生成代码只在实际应用编辑时锁定退出", async () => {
  mocks.source.mockResolvedValueOnce([{ title: "父类方法" }]);
  const write = deferred<{ applied: number; skipped: number }>(); mocks.applySource.mockReturnValueOnce(write.promise);
  await act(async () => root.render(<GenerateDialog open onClose={close} />));
  await act(async () => button("覆盖父类方法…").click());
  await act(async () => button("插入所选（1）").click());
  expect(host.textContent).toContain("正在将代码应用到编辑器"); expect(button("取消等待").disabled).toBe(true);
  await act(async () => { write.resolve({ applied: 1, skipped: 0 }); await write.promise; }); expect(close).toHaveBeenCalledOnce();
});

it("生成成员在等待动作编辑期间取消，晚回复不得进入实际应用", async () => {
  mocks.source.mockResolvedValueOnce([{ title: "父类方法" }]);
  const pending = deferred<unknown>(); mocks.resolveSource.mockReturnValueOnce(pending.promise);
  await act(async () => root.render(<GenerateDialog open onClose={close} />));
  await act(async () => button("覆盖父类方法…").click());
  await act(async () => button("插入所选（1）").click());
  expect(button("取消等待").disabled).toBe(false);
  await act(async () => button("取消等待").click());
  await act(async () => { pending.resolve({ changes: {} }); await pending.promise; });
  expect(mocks.applySource).not.toHaveBeenCalled(); expect(close).toHaveBeenCalledOnce();
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it("重命名引用查找可取消，晚返回清单不复活；写入时保护退出", async () => {
  const pending = deferred<unknown>(); mocks.renamePlan.mockReturnValueOnce(pending.promise);
  await act(async () => root.render(<RenameDialog open path="D:/ws/A.java" onClose={close} />));
  await act(async () => button("下一步：看会改哪些地方").click());
  await act(async () => button("取消等待").click());
  await act(async () => { pending.resolve({ groups: [{ path: "late.java", edits: [{}] }], skipped: [] }); await pending.promise; });
  expect(host.textContent).not.toContain("late.java");
  mocks.renamePlan.mockResolvedValueOnce({ groups: [], skipped: [] });
  await act(async () => button("下一步：看会改哪些地方").click());
  const write = deferred<unknown>(); mocks.renameApply.mockReturnValueOnce(write.promise);
  await act(async () => button("确认改名（0 处）").click());
  expect(button("取消等待").disabled).toBe(true); expect(host.textContent).toContain("等待写入回执");
  await act(async () => { write.resolve({ written: 0, inEditor: 0, skippedReadOnly: [] }); await write.promise; });
  expect(close).toHaveBeenCalledTimes(2);
});

it("重构预览可取消并丢弃晚返回，实际多文件写入继续保护退出", async () => {
  const pending = deferred<unknown>(); mocks.refactorRequest.mockReturnValueOnce(pending.promise);
  await act(async () => root.render(<RefactorWorkbenchHost />));
  await act(async () => button("生成预览").click());
  await act(async () => button("取消等待").click()); expect(mocks.closeRefactor).toHaveBeenCalledOnce();
  await act(async () => { pending.resolve({ filesScanned: 999 }); await pending.promise; });
  expect(host.textContent).not.toContain("999"); expect(mocks.prepare).not.toHaveBeenCalled();
  mocks.refactorRequest.mockResolvedValueOnce({}); mocks.prepare.mockResolvedValueOnce({ files: [{ path: "A.java" }], warnings: [] });
  await act(async () => button("生成预览").click());
  const write = deferred<void>(); mocks.apply.mockReturnValueOnce(write.promise);
  await act(async () => button("应用并写入 1 个文件").click());
  expect(button("取消等待").disabled).toBe(true); expect(host.textContent).toContain("等待写入回执");
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="模拟 Escape"]')!.click());
  expect(mocks.closeRefactor).toHaveBeenCalledOnce();
  await act(async () => { write.resolve(); await write.promise; }); expect(mocks.closeRefactor).toHaveBeenCalledTimes(2);
});
