import { afterEach, expect, it, vi } from "vitest";
import { readImportFile } from "./importFile";
const result = { rows: { headers: ["ID"], rows: [["42"]], lineCount: 2, blankLines: 0 }, encoding: "UTF-8", sheet: "" };
let worker: FakeWorker;
class FakeWorker {
  onmessage?: (event: MessageEvent) => void;
  onerror?: (event: ErrorEvent) => void;
  onmessageerror?: () => void;
  terminate = vi.fn();
  postMessage = vi.fn();
}
function createWorker() { worker = new FakeWorker(); return worker; }
afterEach(() => vi.unstubAllGlobals());
const large = () => new File(["x".repeat(256 * 1024)], "rows.csv");

it("small files retain CSV/JSON semantics without starting a worker", async () => {
  const factory = vi.fn(); vi.stubGlobal("Worker", factory);
  expect((await readImportFile(new File(["ID,NAME\n42,甲"], "rows.csv"))).rows.rows).toEqual([["42", "甲"]]);
  expect((await readImportFile(new File(['[{"ID":42}]'], "rows.json"))).rows.rows).toEqual([["42"]]);
  expect(factory).not.toHaveBeenCalled();
});

it("large files stay pending until the worker result and release the worker afterwards", async () => {
  vi.stubGlobal("Worker", createWorker); const file = large(); const pending = readImportFile(file);
  expect(worker.postMessage).toHaveBeenCalledWith(file); expect(worker.terminate).not.toHaveBeenCalled();
  worker.onmessage?.({ data: { meta: { ...result, rows: { ...result.rows, rows: [] } } } } as MessageEvent);
  worker.onmessage?.({ data: { chunk: result.rows.rows } } as MessageEvent);
  expect(worker.terminate).not.toHaveBeenCalled();
  worker.onmessage?.({ data: { done: true } } as MessageEvent);
  await expect(pending).resolves.toEqual(result); expect(worker.terminate).toHaveBeenCalledOnce();
  expect(worker.postMessage.mock.calls).toEqual([[file], [null], [null]]);
});

it("replacing or closing a file read terminates active parsing and rejects its stale result", async () => {
  vi.stubGlobal("Worker", createWorker); const controller = new AbortController();
  const pending = readImportFile(large(), controller.signal); controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" }); expect(worker.terminate).toHaveBeenCalledOnce();
});

it("worker parse and runtime errors preserve the reason and release resources", async () => {
  vi.stubGlobal("Worker", createWorker);
  const parse = readImportFile(large()); worker.onmessage?.({ data: { error: "不是合法的 JSON" } } as MessageEvent);
  await expect(parse).rejects.toThrow("不是合法的 JSON"); expect(worker.terminate).toHaveBeenCalledOnce();
  const preventDefault = vi.fn();
  const runtime = readImportFile(large()); worker.onerror?.({ message: "worker failed", preventDefault } as unknown as ErrorEvent);
  await expect(runtime).rejects.toThrow("worker failed"); expect(worker.terminate).toHaveBeenCalledOnce();
  expect(preventDefault).toHaveBeenCalledOnce();
  const message = readImportFile(large()); worker.onmessageerror?.();
  await expect(message).rejects.toThrow("结果无法读取"); expect(worker.terminate).toHaveBeenCalledOnce();
});

it("does not parse a large file on the UI thread when Worker is unavailable", async () => {
  vi.stubGlobal("Worker", undefined); await expect(readImportFile(large())).rejects.toThrow("后台解析大文件");
});
