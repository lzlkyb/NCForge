// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ColumnInfo } from "../lib/dbApi";
import { useImportSource } from "./useImportSource";

const mocks = vi.hoisted(() => ({ readImportFile: vi.fn(), columns: vi.fn() }));
vi.mock("../lib/importFile", () => ({ readImportFile: mocks.readImportFile }));
vi.mock("../lib/dbApi", () => ({ dbApi: { columns: mocks.columns } }));
vi.mock("../lib/operations", () => ({ beginOperation: vi.fn(() => ({ finish: vi.fn() })) }));
vi.mock("../lib/dbOperations", () => ({ dbTaskSpec: () => ({ key: "import.read" }) }));
vi.mock("../lib/db", () => ({ friendlyDbError: (e: unknown) => String(e) }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cols = (names: string[]): ColumnInfo[] => names.map(name => ({
  name, type: "VARCHAR2", size: 20, full: "VARCHAR2(20)", nullable: true, pk: false,
  default: null, comment: null, zh: null,
}));
const parsed = { headers: ["ID", "NAME"], rows: [["1", "a"]], lineCount: 2, blankLines: 0 };
const file = () => new File(["ID,NAME\n1,a"], "data.csv", { type: "text/csv" });
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
};

let root: Root;
let host: HTMLDivElement;
let api!: ReturnType<typeof useImportSource>;
function Probe({ cols: targetCols }: { cols: ColumnInfo[] | null }) {
  api = useImportSource({ connId: "c", table: "T", cols: targetCols, setErr: vi.fn() });
  return null;
}
const render = (targetCols: ColumnInfo[] | null) => act(async () => root.render(<Probe cols={targetCols} />));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.readImportFile.mockResolvedValue({ rows: parsed, encoding: "UTF-8", sheet: "" });
  mocks.columns.mockResolvedValue({ columns: cols(["NAME", "ID"]) });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("文件先到、目标列后到时，目标到达会补自动映射", async () => {
  const target = deferred<{ columns: ColumnInfo[] }>();
  mocks.columns.mockReturnValue(target.promise);
  await render(null);
  await act(async () => api.readFile(file()));
  expect(api.map).toEqual([]);

  await act(async () => { target.resolve({ columns: cols(["NAME", "ID"]) }); await target.promise; });
  expect(api.map).toEqual([1, 0]);
});

it("目标列先到时，文件读取完成即自动映射", async () => {
  await render(cols(["NAME", "ID"]));
  await act(async () => api.readFile(file()));
  expect(api.map).toEqual([1, 0]);
});

it("重选文件会清掉旧日期格式，避免套到新文件", async () => {
  await render(cols(["NAME", "ID"]));
  await act(async () => api.setFmt({ 1: "ymd" }));
  expect(api.fmt).toEqual({ 1: "ymd" });
  await act(async () => api.readFile(file()));
  expect(api.fmt).toEqual({});
});

it("用户手改映射后，目标列刷新不会覆盖手动选择", async () => {
  await render(cols(["NAME", "ID"]));
  await act(async () => api.readFile(file()));
  expect(api.map).toEqual([1, 0]);
  await act(async () => api.setMap([0, -1]));
  await render(cols(["ID", "NAME"]));
  expect(api.map).toEqual([0, -1]);
});

it("重选文件终止上次解析，迟到的结果不覆盖当前文件", async () => {
  const first = deferred<{ rows: typeof parsed; encoding: string; sheet: string }>();
  mocks.readImportFile.mockReturnValueOnce(first.promise);
  await render(cols(["ID", "NAME"]));
  let pending!: Promise<void>;
  await act(async () => { pending = api.readFile(file()); });
  const signal = mocks.readImportFile.mock.calls[0][1] as AbortSignal;
  await act(async () => api.readFile(new File(["ID,NAME\n2,b"], "next.csv")));
  expect(signal.aborted).toBe(true);
  await act(async () => {
    first.resolve({ rows: { ...parsed, rows: [["old", "stale"]] }, encoding: "UTF-8", sheet: "" });
    await pending;
  });
  expect(api.src.name).toBe("next.csv");
  expect(api.parsed?.rows).toEqual(parsed.rows);
  expect(api.src.reading).toBe(false);
});

it("关闭导入窗口终止读取并忽略迟到的结果", async () => {
  const first = deferred<{ rows: typeof parsed; encoding: string; sheet: string }>();
  mocks.readImportFile.mockReturnValueOnce(first.promise);
  await render(cols(["ID", "NAME"]));
  let pending!: Promise<void>;
  await act(async () => { pending = api.readFile(file()); });
  const signal = mocks.readImportFile.mock.calls[0][1] as AbortSignal;
  await act(async () => root.render(null));
  expect(signal.aborted).toBe(true);
  first.resolve({ rows: parsed, encoding: "UTF-8", sheet: "" });
  await pending;
});
