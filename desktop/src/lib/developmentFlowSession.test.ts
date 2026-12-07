import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_DEVELOPMENT_OPTIONS, type DevelopmentRuntime, type DevelopmentService, type DevelopmentTarget } from "./developmentFlow";
import { cancelOperation, canRetryOperation, clearCompletedOperations, getOperations, retryOperation } from "./operations";
import { developmentFlowStore, dismissDevelopmentResult, retryDevelopmentFlow, runDevelopmentFlow } from "./developmentFlowSession";

const mocks = vi.hoisted(() => ({ root: "D:/workspace", runtime: vi.fn(), toast: vi.fn(), listeners: new Set<() => void>() }));
vi.mock("./developmentFlowRuntime", () => ({ developmentRuntime: mocks.runtime }));
vi.mock("./workspaceSession", () => ({ getSession: () => ({ root: mocks.root, compiling: false }), subscribe: (fn: () => void) => { mocks.listeners.add(fn); return () => mocks.listeners.delete(fn); } }));
vi.mock("./projectRoots", () => ({ knownProjectRoots: (root: string) => [root], targetProjectRoot: () => mocks.root }));
vi.mock("./ncTasks", () => ({ isNcTaskRunning: () => false }));
vi.mock("../components/ui/toast", () => ({ toast: mocks.toast }));
const settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
let rt: DevelopmentRuntime;
let services: Record<DevelopmentTarget, DevelopmentService>;
beforeEach(() => {
  mocks.root = "D:/workspace"; mocks.toast.mockClear(); mocks.runtime.mockReset(); clearCompletedOperations(); dismissDevelopmentResult();
  services = { middleware: { state: "stopped", projectRoot: mocks.root }, client: { state: "stopped", projectRoot: mocks.root, serverReachable: true } };
  rt = {
    root: mocks.root, currentRoot: () => mocks.root, launchProject: () => "D:/workspace",
    status: async target => ({ ...services[target] }), compile: vi.fn(async () => true), cancelCompile: vi.fn(async () => {}), deploy: vi.fn(async () => {}),
    start: vi.fn(async (target: DevelopmentTarget, _debug: boolean, id: string) => { Object.assign(services[target], { state: "running", runId: id }); return id; }),
    stop: vi.fn(async () => {}), attach: vi.fn(async () => {}), requestId: () => crypto.randomUUID(),
  };
  mocks.runtime.mockImplementation(() => rt);
});
afterEach(() => { expect(mocks.listeners.size).toBe(0); clearCompletedOperations(); dismissDevelopmentResult(); });

it("only selected real steps become confirmed, with one shared operation and traceable projects", async () => {
  const seen: string[] = [], off = developmentFlowStore.subscribe(() => { const s = developmentFlowStore.get(); seen.push(s.steps.map(step => step.id + ":" + step.state).join(",")); });
  await runDevelopmentFlow({ ...DEFAULT_DEVELOPMENT_OPTIONS, client: false, deploy: false }); off();
  const result = developmentFlowStore.get();
  expect(result.steps.map(step => step.id)).toEqual(["check", "middleware"]);
  expect(result.steps.every(step => step.state === "success")).toBe(true);
  expect(seen.some(text => text.includes("middleware:running"))).toBe(true);
  expect(result).toMatchObject({ state: "success", projects: { middleware: mocks.root, client: null } });
  expect(result.detail).toContain("业务健康尚未验证");
  expect(result.endedAt).not.toBeNull(); expect(getOperations()).toHaveLength(1);
  expect(getOperations()[0]).toMatchObject({ id: result.operationId, state: "success" });
  expect(rt.compile).not.toHaveBeenCalled(); expect(rt.deploy).not.toHaveBeenCalled();
});

it("retry rechecks preparation from disk, freezes launch choices and reuses completed services", async () => {
  const options = { ...DEFAULT_DEVELOPMENT_OPTIONS, compile: true };
  const overrides = { middleware: { projectRoot: "D:/workspace" } };
  let attempts = 0;
  rt.start = vi.fn(async (target: DevelopmentTarget, _debug: boolean, id: string) => { if (target === "client" && attempts++ === 0) throw Error("客户端主类缺失"); Object.assign(services[target], { state: "running", runId: id }); return id; });
  await runDevelopmentFlow(options, undefined, overrides);
  const failed = developmentFlowStore.get();
  expect(failed.state).toBe("failed"); expect(failed.steps.find(step => step.id === "client")?.state).toBe("failed");
  expect(failed.steps.find(step => step.id === "middleware")?.state).toBe("success");
  options.compile = false; overrides.middleware.projectRoot = "D:/changed";
  expect(canRetryOperation(failed.operationId!)).toBe(true);
  await retryOperation(failed.operationId!);
  expect(developmentFlowStore.get().state).toBe("success");
  expect(mocks.runtime.mock.calls[1][2]).toEqual({ middleware: { projectRoot: "D:/workspace" } });
  expect(rt.compile).toHaveBeenCalledTimes(2); expect(rt.deploy).toHaveBeenCalledTimes(2);
  expect(vi.mocked(rt.start).mock.calls.filter(([target]) => target === "middleware")).toHaveLength(1);
  expect(developmentFlowStore.get().detail).toContain("已复用中间件");
  const count = mocks.runtime.mock.calls.length;
  await retryDevelopmentFlow(failed.operationId!); expect(mocks.runtime).toHaveBeenCalledTimes(count);
});

it("cross-workspace retry is blocked and failed preparation never confirms later steps", async () => {
  rt.deploy = vi.fn(async () => { throw Error("目标目录不可写"); });
  await runDevelopmentFlow(DEFAULT_DEVELOPMENT_OPTIONS);
  const failed = developmentFlowStore.get();
  expect(failed.steps.find(step => step.id === "deploy")?.state).toBe("failed");
  expect(failed.steps.filter(step => ["middleware", "connection", "client"].includes(step.id)).every(step => step.state === "pending")).toBe(true);
  mocks.root = "D:/other"; await retryDevelopmentFlow(failed.operationId!);
  expect(mocks.runtime).toHaveBeenCalledOnce(); expect(rt.start).not.toHaveBeenCalled();
  expect(mocks.toast).toHaveBeenLastCalledWith("请先返回任务所属工作区再重试", "warning");
});

it("cancel waits for actual compiler completion and duplicate starts never create another flight", async () => {
  let resolve!: (ok: boolean) => void;
  rt.compile = vi.fn(() => new Promise<boolean>(done => { resolve = done; }));
  const job = runDevelopmentFlow({ ...DEFAULT_DEVELOPMENT_OPTIONS, compile: true }); await settle();
  const id = developmentFlowStore.get().operationId!;
  await runDevelopmentFlow(DEFAULT_DEVELOPMENT_OPTIONS);
  expect(getOperations()).toHaveLength(1);
  await cancelOperation(id);
  expect(developmentFlowStore.get().state).toBe("cancelling");
  expect(getOperations()[0].state).toBe("cancelling");
  resolve(true); await job;
  expect(developmentFlowStore.get().state).toBe("cancelled");
  expect(developmentFlowStore.get().steps.find(step => step.id === "compile")?.state).toBe("cancelled");
  expect(rt.cancelCompile).toHaveBeenCalledOnce(); expect(rt.deploy).not.toHaveBeenCalled(); expect(rt.start).not.toHaveBeenCalled();
});

it("a failed cancellation never becomes a confirmed cancellation or successful step", async () => {
  let resolve!: (ok: boolean) => void;
  rt.compile = vi.fn(() => new Promise<boolean>(done => { resolve = done; }));
  rt.cancelCompile = vi.fn(async () => { throw Error("停止请求失败"); });
  const job = runDevelopmentFlow({ ...DEFAULT_DEVELOPMENT_OPTIONS, compile: true }); await settle();
  await cancelOperation(developmentFlowStore.get().operationId!);
  expect(developmentFlowStore.get().state).toBe("running");
  expect(developmentFlowStore.get().detail).toBe("停止请求失败");
  resolve(true); await job;
  expect(developmentFlowStore.get().state).toBe("failed");
  expect(developmentFlowStore.get().steps.find(step => step.id === "compile")?.state).toBe("failed");
  expect(rt.deploy).not.toHaveBeenCalled(); expect(rt.start).not.toHaveBeenCalled();
});
