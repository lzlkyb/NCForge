// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MdpPreview, MdpReceipt } from "../../lib/bmfMdp";

const ipc = vi.hoisted(() => vi.fn());
vi.mock("../../lib/tauri", () => ({ invoke: ipc }));

import { MetaMdpPublish } from "./MetaMdpPublish";

const path = "D:/work/uapbd/METADATA/demo.bmf";
const studio = "D:/UAP Studio";
const url = "jdbc:oracle:thin:@//test.example:1521/NC";
const preview: MdpPreview = {
  ticket: "review1", component: "demo", version: 3, targetId: "uat", targetName: "测试库", studio,
  plan: {
    provider: "MDP", database: "NC_TEST / UAT", schema: "NC65", user: "NC65", industry: "0", versionType: 0,
    versions: ["2"], steps: [{ sql: "insert into md_component values (?)", bindings: ["1 · setInt · 3"] }],
  },
};
const timeout: MdpReceipt = { status: "unknown", applied: 0, total: 1, readback: null, message: "回读超时" };
const verified = { database: preview.plan.database, schema: preview.plan.schema, user: "NC65", versions: ["3"], verified: true };

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLElement;

beforeEach(() => {
  ipc.mockReset();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const button = (text: string) => [...document.querySelectorAll("button")].find((element) => element.textContent?.trim() === text)!;
const calls = (command: string) => ipc.mock.calls.filter(([name]) => name === command);

it("只对已保存的 Oracle 测试目标预演，确认后执行一次并允许独立回读", async () => {
  ipc.mockImplementation((command: string) => {
    switch (command) {
      case "db_conn_list": return Promise.resolve([
        { id: "uat", name: "测试库", env: "test", url },
        { id: "prod", name: "生产库", env: "prod", url },
      ]);
      case "bmf_mdp_current": return Promise.resolve(null);
      case "pick_folder": return Promise.resolve(studio);
      case "bmf_mdp_probe": return Promise.resolve({ provider: "MDP" });
      case "bmf_mdp_prepare": return Promise.resolve(preview);
      case "bmf_mdp_publish": return Promise.resolve(timeout);
      case "bmf_mdp_readback": return Promise.resolve(verified);
      default: throw new Error(command);
    }
  });
  await act(async () => root.render(<MetaMdpPublish path={path} ready />));
  expect(button("生成只读预演").disabled).toBe(true);
  await act(async () => button("选择 UAP Studio").click());
  const target = host.querySelector("select")!;
  await act(async () => {
    target.value = "prod";
    target.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(host.textContent).toContain("生产环境已阻断");
  expect(button("生成只读预演").disabled).toBe(true);
  expect(calls("bmf_mdp_prepare")).toHaveLength(0);
  await act(async () => {
    target.value = "uat";
    target.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => button("生成只读预演").click());
  expect(calls("bmf_mdp_prepare")).toEqual([["bmf_mdp_prepare", { path, studio, id: "uat" }]]);
  expect(host.textContent).toContain(preview.plan.steps[0].sql);
  expect(host.textContent).toContain("参数 1 · setInt · 3");
  await act(async () => button("确认发布").click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(button("发布并回读").disabled).toBe(true);
  await act(async () => dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  expect(button("发布并回读").disabled).toBe(true);
  await act(async () => {
    const name = dialog.querySelector<HTMLInputElement>("input:not([type])")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "demo");
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("发布并回读").click());
  expect(calls("bmf_mdp_publish")).toEqual([["bmf_mdp_publish", { ticket: "review1", confirmation: "demo" }]]);
  expect(host.textContent).toContain("发布结果待确认");
  await act(async () => button("重新回读").click());
  expect(calls("bmf_mdp_publish")).toHaveLength(1);
  expect(calls("bmf_mdp_readback")).toEqual([["bmf_mdp_readback", { ticket: "review1" }]]);
  expect(host.textContent).toContain("库内登记已核验");
  expect(host.textContent).toContain("运行时缓存和 VO 读取");
});

it("返回发布页时恢复待回读的记录", async () => {
  ipc.mockImplementation((command: string) => {
    if (command === "bmf_mdp_current") return Promise.resolve({ preview, receipt: timeout });
    if (command === "db_conn_list") return Promise.resolve([]);
    if (command === "bmf_mdp_readback") return Promise.resolve(verified);
    throw new Error(command);
  });
  await act(async () => root.render(<MetaMdpPublish path={path} ready={false} />));
  expect(host.textContent).toContain("发布结果待确认");
  await act(async () => button("重新回读").click());
  expect(host.textContent).toContain("库内登记已核验");
  expect(calls("bmf_mdp_publish")).toHaveLength(0);
});
