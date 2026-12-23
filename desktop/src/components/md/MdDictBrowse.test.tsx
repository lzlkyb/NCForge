// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DictTab } from "../../lib/dbStore";
import type { DictMode, MdLookupTable } from "../../lib/mdDictBrowse";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  toast: vi.fn(),
  state: {
    conns: [{ id: "saved", name: "NC 测试库", user: "APP", url: "jdbc:oracle:thin:@test", engine: "rust", source: "manual" }],
    rt: { saved: { status: "connected", currentSchema: "APP" } },
  },
}));
vi.mock("../../lib/tauri", () => ({ invoke: mocks.invoke }));
vi.mock("../ui/toast", () => ({ toast: mocks.toast }));
vi.mock("../../lib/dbStore", () => ({
  useDbSelector: (select: (state: typeof mocks.state) => unknown) => select(mocks.state),
  tabOf: vi.fn(),
  activateTab: vi.fn(),
  connOf: () => mocks.state.conns[0],
}));

import { MdDictBrowse } from "./MdDictBrowse";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ORDER: MdLookupTable = {
  name: "PO_ORDER", displayName: "采购订单", schema: "APP", metadataId: "md-order", resid: "Order",
  classes: [{ id: "cl-order", name: "OrderVO", fullName: "nc.vo.OrderVO" }],
  fields: [
    { name: "PK_ORDER", displayName: "采购主键", type: "CHAR(20)" },
    { name: "PK_VENDOR", displayName: "供应商", type: "CHAR(20)" },
  ],
  references: [
    { sourceTable: "PO_ORDER", sourceColumn: "PK_VENDOR", targetTable: "BD_VENDOR", targetColumn: "PK", kind: "foreignKey" },
    { sourceTable: "PO_LINE", sourceColumn: "HEADER", targetTable: "PO_ORDER", targetColumn: "PK_ORDER", kind: "ncClass" },
  ],
  notes: [],
};
const VENDOR: MdLookupTable = {
  name: "BD_VENDOR", displayName: "供应商档案", schema: "APP", metadataId: "", resid: "", classes: [],
  fields: [{ name: "PK", displayName: "供应商主键", type: "CHAR(20)" }],
  references: [], notes: [],
};
const LINE: MdLookupTable = {
  ...ORDER, name: "PO_LINE", displayName: "采购明细", metadataId: "md-line", resid: "OrderLine",
  references: [ORDER.references[1]],
};
const SAVED = { path: "D:/exports/NC数据字典.html", dir: "D:/exports", name: "NC数据字典.html", bytes: 128 };

const page = (...tables: MdLookupTable[]) => ({
  tables: tables.map(({ name, displayName }) => ({ name, displayName })),
  nextOffset: null,
  truncated: false,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => { resolve = accept; });
  return { promise, resolve };
}

async function respond(command: string, args: { keyword?: string; name?: string }) {
  if (command === "nc_md_lookup") return args.keyword === "PO_LINE" ? page(LINE) : page(ORDER, VENDOR);
  if (command === "nc_md_lookup_table") return [ORDER, VENDOR, LINE].find((table) => table.name === args.name);
  if (command === "nc_md_lookup_export") return SAVED;
  if (command === "db_export_reveal") return null;
  throw new Error(command);
}

let root: Root;
let client: QueryClient;
let host: HTMLDivElement;
const tab = { id: "dict-test", connId: "saved" } as DictTab;

const pause = (delay: number) => new Promise((resolve) => setTimeout(resolve, delay));
async function flush() {
  for (let i = 0; i < 5; i++) await act(async () => { await pause(0); });
}

async function mount(mode: DictMode = "lookup") {
  await act(async () => root.render(
    <QueryClientProvider client={client}><MdDictBrowse tab={tab} mode={mode} modeBar={null} /></QueryClientProvider>,
  ));
  await flush();
}

async function typeSearch(text: string) {
  const input = host.querySelector<HTMLInputElement>(".md-browse-search input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
}

async function click(text: string) {
  const button = [...host.querySelectorAll("button")].find((item) => item.textContent?.trim() === text);
  expect(button?.disabled).toBe(false);
  await act(async () => button!.click());
  await flush();
}

const title = () => host.querySelector(".md-browse-title")?.textContent;
const names = () => [...host.querySelectorAll(".md-browse-object")].map((item) => item.textContent);

beforeEach(() => {
  mocks.invoke.mockReset().mockImplementation(respond);
  mocks.state.rt.saved.status = "connected";
  client = new QueryClient();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  client.clear();
  host.remove();
});

describe("在线和离线数据字典", () => {
  it("以请求关键词为准，晚到的搜索结果不会覆盖对象列表", async () => {
    const old = deferred<ReturnType<typeof page>>();
    mocks.invoke.mockImplementation((command, args) => {
      if (command === "nc_md_lookup") return args.keyword ? Promise.resolve(page(VENDOR)) : old.promise;
      return respond(command, args);
    });
    await mount();
    await typeSearch("供应商");
    await act(async () => { await pause(240); });
    await flush();
    expect(title()).toContain("供应商档案");
    expect(mocks.invoke).toHaveBeenCalledWith("nc_md_lookup", {
      id: "saved", schema: "APP", keyword: "供应商", offset: 0,
    });

    await act(async () => old.resolve(page(ORDER)));
    await flush();
    expect(names()).toEqual(["BD_VENDOR供应商档案"]);
    expect(mocks.invoke).not.toHaveBeenCalledWith("nc_md_lookup_table", expect.objectContaining({ name: ORDER.name }));
  });

  it("旧表详情返回时保留新表，导出也只读取当前可见结果", async () => {
    const old = deferred<MdLookupTable>();
    mocks.invoke.mockImplementation((command, args) =>
      command === "nc_md_lookup_table" && args.name === ORDER.name ? old.promise : respond(command, args));
    await mount();
    await click("BD_VENDOR供应商档案");
    expect(title()).toContain("供应商档案");
    await act(async () => old.resolve(ORDER));
    await flush();
    expect(title()).toContain("供应商档案");
    await click("导出 CSV");
    expect(mocks.invoke).toHaveBeenCalledWith("nc_md_lookup_export", expect.objectContaining({
      format: "csv",
      doc: expect.objectContaining({ tables: [VENDOR] }),
    }));
    await click("导出离线字典");
    expect(mocks.invoke).toHaveBeenCalledWith("nc_md_lookup_export", expect.objectContaining({
      format: "html",
      doc: expect.objectContaining({ tables: [VENDOR], source: "NC 测试库" }),
    }));
  });

  it("跟随出向字段与入向引用，断开连接后仍能浏览和导出捕获的表", async () => {
    await mount();
    const filter = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => filter.click());
    expect(host.querySelectorAll("tbody tr")).toHaveLength(1);
    await click("导出 CSV");
    expect(mocks.invoke).toHaveBeenCalledWith("nc_md_lookup_export", expect.objectContaining({
      doc: expect.objectContaining({ tables: [{ ...ORDER, fields: [ORDER.fields[1]] }] }),
    }));
    await click("BD_VENDOR");
    expect(title()).toContain("供应商档案");
    await click("PO_ORDER采购订单");
    await click("引用关系");
    expect(host.textContent).toContain("PO_LINE.HEADER");
    await click("查看 PO_LINE");
    expect(title()).toContain("采购明细");
    expect(mocks.invoke).toHaveBeenCalledWith("nc_md_lookup_table", { id: "saved", schema: "APP", name: "PO_LINE" });

    mocks.state.rt.saved.status = "idle";
    const calls = mocks.invoke.mock.calls.length;
    await mount("offline");
    expect(title()).toContain("离线快照");
    await typeSearch("供应商主键");
    expect(names()).toEqual(["BD_VENDOR供应商档案"]);
    expect(mocks.invoke).toHaveBeenCalledTimes(calls);
    await click("导出离线字典");
    expect(mocks.invoke).toHaveBeenLastCalledWith("nc_md_lookup_export", expect.objectContaining({
      format: "html",
      doc: expect.objectContaining({
        tables: expect.arrayContaining([ORDER, VENDOR, LINE]),
      }),
    }));
    await click("打开所在文件夹");
    expect(mocks.invoke).toHaveBeenLastCalledWith("db_export_reveal", { path: SAVED.path });
  });

  it("连接断开时停用在线读取并保留离线入口", async () => {
    mocks.state.rt.saved.status = "idle";
    await mount();
    expect(host.textContent).toContain("连接一个已保存的数据库");
    expect(mocks.invoke).not.toHaveBeenCalled();
    await mount("offline");
    expect(host.textContent).toContain("在线打开表后");
    expect(mocks.invoke).not.toHaveBeenCalled();
  });
});
