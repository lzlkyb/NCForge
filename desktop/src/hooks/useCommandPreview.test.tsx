// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useCommandPreview } from "./useCommandPreview";
import { invalidateWorkspaceRequests } from "../lib/workspaceEpoch";

const mocks = vi.hoisted(() => ({ errorToast: vi.fn() }));
vi.mock("../lib/errorToast", () => ({ errorToast: mocks.errorToast }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let api: ReturnType<typeof useCommandPreview<string>>;

function Probe() {
  api = useCommandPreview<string>();
  return null;
}

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
};

beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("只展示最后一次预览，早到的旧回复不能覆盖新配置", async () => {
  const first = deferred<string>();
  const second = deferred<string>();
  await act(async () => root.render(<Probe />));
  let oldRun!: Promise<void>;
  let newRun!: Promise<void>;
  await act(async () => { oldRun = api.load(() => first.promise, "生成命令行"); });
  await act(async () => { newRun = api.load(() => second.promise, "生成命令行"); });

  await act(async () => { second.resolve("new"); await newRun; });
  expect(api.preview).toBe("new");
  await act(async () => { first.resolve("old"); await oldRun; });
  expect(api.preview).toBe("new");
  expect(api.previewing).toBe(false);
});

it("工作区切换后丢弃旧预览，已有结果也不再展示", async () => {
  await act(async () => root.render(<Probe />));
  await act(async () => { await api.load(async () => "old workspace", "生成命令行"); });
  expect(api.preview).toBe("old workspace");

  const pending = deferred<string>();
  let run!: Promise<void>;
  await act(async () => { run = api.load(() => pending.promise, "生成命令行"); });
  await act(async () => {
    invalidateWorkspaceRequests();
    root.render(<Probe />);
  });
  expect(api.preview).toBeNull();
  await act(async () => { pending.resolve("late"); await run; });
  expect(api.preview).toBeNull();
  expect(api.previewing).toBe(false);
});

it("关闭对话框后，在飞的预览不能重新打开它", async () => {
  const pending = deferred<string>();
  await act(async () => root.render(<Probe />));
  let run!: Promise<void>;
  await act(async () => { run = api.load(() => pending.promise, "生成命令行"); });
  await act(async () => api.close());
  await act(async () => { pending.resolve("late"); await run; });
  expect(api.preview).toBeNull();
  expect(api.previewing).toBe(false);
});
