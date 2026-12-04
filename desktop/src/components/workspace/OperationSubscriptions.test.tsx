// @vitest-environment jsdom
import { act, Profiler, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { beginOperation, clearCompletedOperations, type OperationHandle } from "../../lib/operations";
import { EditorBanners } from "./EditorBanners";
import { TreeHeader } from "./TreeHeader";
import { LangBadge } from "./LangBadge";
import { TaskMenu } from "./TaskMenu";
import { NoWorkspace } from "./NoWorkspace";
import { DevelopmentFlowControl } from "../services/DevelopmentFlowControl";

vi.mock("../../lib/lang", () => ({
  useLangView: () => ({ enabled: true, unknown: true, message: "" }),
  inLangModule: vi.fn(), langCacheClear: vi.fn(), langCacheStats: vi.fn(),
  refreshLangStatus: vi.fn(), restartLang: vi.fn(), startLangNow: vi.fn(), stopLang: vi.fn(),
}));
vi.mock("../../lib/lightMode", () => ({ setLightMode: vi.fn() }));
vi.mock("../../lib/ncTasks", () => ({
  listTasks: () => [], runTask: vi.fn(), STEP_SHORT: {}, isNcTaskRunning: () => false,
}));
vi.mock("../../lib/developmentFlowRuntime", () => ({ developmentRuntime: vi.fn() }));
vi.mock("../../hooks/useDevelopmentFlow", () => ({
  useDevelopmentFlow: () => ({
    root: "C:/w", config: { compile: true, deploy: true, client: true, debug: false, autoAttach: false },
    running: false, snapshot: { state: "idle", phase: "" }, debugFromConfigs: [],
    staleConfig: false, save: vi.fn(), start: vi.fn(),
  }),
}));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement, root: Root;
let operations: OperationHandle[];
beforeEach(() => {
  vi.useFakeTimers(); clearCompletedOperations(); operations = [];
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  operations.forEach(operation => operation.finish()); clearCompletedOperations();
  host.remove(); vi.useRealTimers();
});
const noop = () => {};
const begin = (key: string) => {
  const operation = beginOperation({ key, label: key })!; operations.push(operation); return operation;
};
const editorProps = {
  active: null, activePath: "C:/w/A.java", conflictPath: "C:/w/A.java", encodingIssue: null, showLargeHint: false,
  onUnifyEol: noop, onReload: noop, onOverwriteSave: noop, onSaveUtf8: noop, onDismissLargeHint: noop,
};
const cases: { name: string; key: string; view: ReactNode; selector: string }[] = [
  { name: "编辑器冲突提示", key: "file.save:c:/w/a.java", view: <EditorBanners {...editorProps} />, selector: '[data-variant="destructive"]' },
  { name: "资源树工具栏", key: "workspace.switch", view: <TreeHeader root="C:/w" canCollapse onCollapseAll={noop} onCreateFile={noop} onCreateDir={noop} />, selector: '[aria-label="导入或管理工程"]' },
  { name: "代码智能状态栏", key: "language.control", view: <LangBadge activePath="C:/w/A.java" />, selector: ".wb-lang" },
  { name: "开发任务菜单", key: "nc.task", view: <TaskMenu root="C:/w" compiling={false} />, selector: '[aria-label="运行 NC 任务"]' },
  { name: "未打开工程页", key: "workspace.switch", view: <NoWorkspace recents={[]} onOpen={async () => null} />, selector: '[data-variant="default"]' },
  { name: "开始开发控件", key: "service.start", view: <DevelopmentFlowControl />, selector: ".development-start" },
];

it.each(cases)("$name 不因无关进度重绘，相关任务开始和结束仍立即更新", ({ key, view, selector }) => {
  const commits = vi.fn();
  act(() => root.render(<Profiler id={key} onRender={commits}>{view}</Profiler>));
  const button = () => host.querySelector<HTMLButtonElement>(selector)!;
  expect(button().disabled).toBe(false);
  const mountedCommits = commits.mock.calls.length;
  let unrelated!: OperationHandle;
  act(() => { unrelated = begin("export:other"); });
  for (let done = 1; done <= 8; done++) {
    act(() => { unrelated.update({ progress: { done, total: 10 } }); vi.advanceTimersByTime(125); });
  }
  act(() => unrelated.finish());
  expect(commits).toHaveBeenCalledTimes(mountedCommits);
  let related!: OperationHandle;
  act(() => { related = begin(key); });
  expect(button().disabled).toBe(true);
  expect(commits.mock.calls.length).toBeGreaterThan(mountedCommits);
  act(() => related.finish());
  expect(button().disabled).toBe(false);
});

it("开发入口在最后一个冲突任务结束前保持锁定，中间进度无需重绘", () => {
  const commits = vi.fn();
  act(() => root.render(<Profiler id="development" onRender={commits}><DevelopmentFlowControl /></Profiler>));
  let first!: OperationHandle, second!: OperationHandle;
  act(() => { first = begin("service.start"); second = begin("client.start"); });
  const button = host.querySelector<HTMLButtonElement>(".development-start")!;
  expect(button.disabled).toBe(true);
  const lockedCommits = commits.mock.calls.length;
  act(() => { first.update({ phase: "正在握手" }); first.finish(); });
  expect(button.disabled).toBe(true);
  expect(commits).toHaveBeenCalledTimes(lockedCommits);
  act(() => second.finish());
  expect(button.disabled).toBe(false);
});
