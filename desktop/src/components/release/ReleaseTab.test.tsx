// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RELEASE_ENVS_KEY } from "../../hooks/useReleaseEnvs";
import { RELEASE_RECENT_KEY } from "../../hooks/useReleaseRecent";
import { invoke } from "../../lib/tauri";
import { openReleasePage } from "../../lib/releaseJump";
import { ViewActivityContext } from "../../lib/viewActivity";
import ReleaseTab from "./ReleaseTab";

vi.mock("../../lib/tauri", () => ({ invoke: vi.fn(), listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }) }));
vi.mock("../../hooks/usePrefersReducedMotion", () => ({ usePrefersReducedMotion: () => true }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const envs = ["a", "b", "c"].map((id) => ({ id, name: "环境" + id, url: "https://" + id, user: "dev", hasSecret: true }));
const config = { envs, serial: false };
const zip = "D:/out/7510_采购_20261228.zip";
const calls = vi.mocked(invoke);
const submissions = () => calls.mock.calls.filter(([cmd]) => cmd === "release_submit").map(([, args]) => args);
let client: QueryClient;
let root: Root;
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  client.setQueryData(RELEASE_ENVS_KEY, config);
  const node = document.createElement("div");
  document.body.append(node);
  root = createRoot(node);
  calls.mockReset().mockImplementation(async (cmd) => {
    if (cmd === "launch_history") return [];
    if (cmd === "ftp_servers") return { servers: [], conflict: "ask" };
    if (cmd === "release_pick_zips") return [zip];
    if (cmd === "release_envs") return config;
    if (cmd === "release_recent") return [];
    if (cmd === "release_submit")
      return envs
        .map(({ id, name }) => ({
          envId: id,
          name,
          ok: id === "a" || submissions().length === 2,
          uncertain: id === "c",
          msg: "回复" + id,
        }))
        .filter((r) => submissions().length === 1 || r.envId === "b");
    throw new Error(cmd);
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  document.body.replaceChildren();
});
const render = async (active = true) =>
  act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <ViewActivityContext.Provider value={active}>
          <ReleaseTab />
        </ViewActivityContext.Provider>
      </QueryClientProvider>,
    ),
  );
const button = (label: string) => Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === label)!;
const click = async (label: string) => act(async () => button(label).click());

it("没有环境时直接引导设置，不请求发版记录", async () => {
  client.setQueryData(RELEASE_ENVS_KEY, { envs: [], serial: false });
  await render();
  expect(button("配置发版环境")).toBeTruthy();
  expect(calls).not.toHaveBeenCalled();
});
it("确认后才发出请求，保留默认值，重试只发给明确未建单的环境", async () => {
  await render();
  await click("选择补丁包");
  expect(document.querySelector("textarea")?.value).toBe("采购");
  await click("下一步，核对");
  expect(submissions()).toHaveLength(0);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("核对 3 个环境");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("不重启服务");
  await click("确认发版");
  expect(submissions()).toEqual([
    {
      memo: "采购",
      serial: false,
      restart: false,
      rows: [expect.objectContaining({ path: zip, envId: null, questionid: "7510" })],
    },
  ]);
  expect(document.body.textContent).toContain("待确认");
  await click("仅重试失败环境");
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain("环境c");
  await click("确认重试");
  expect(submissions()[1]).toMatchObject({ rows: [{ path: zip, envId: "b" }] });
  expect(button("仅重试失败环境")).toBeUndefined();
  expect(document.body.textContent).toContain("回复c");
});
it("单环境直接选择重启，返回修改保留选择，确认后才随补丁提交", async () => {
  await render();
  await click("选择补丁包");
  await click("环境a");
  expect(document.body.textContent).not.toContain("高级设置");
  const cards = document.querySelectorAll<HTMLLabelElement>('[role="radiogroup"] label');
  expect(cards).toHaveLength(2);
  expect(cards[0].querySelector("input")?.checked).toBe(true);
  expect(cards[1].textContent).toContain("发版并重启");
  await act(async () => cards[1].click());
  expect(document.body.textContent).toContain("生产环境会拒绝重启请求");
  await click("下一步，核对");
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain("部署补丁并重启测试服务");
  expect(dialog?.textContent).toContain("重启期间");
  expect(dialog?.textContent).not.toContain("环境b");
  await click("返回修改");
  expect(cards[1].querySelector("input")?.checked).toBe(true);
  expect(submissions()).toHaveLength(0);
  await click("下一步，核对");
  await click("确认发版并重启");
  expect(submissions()).toMatchObject([{ restart: true, serial: false, rows: [{ path: zip, envId: "a" }] }]);
  expect(calls.mock.calls.some(([cmd]) => cmd === "release_restart")).toBe(false);
});
it("多环境可独立设置发送方式，重试只对失败的环境请求重启", async () => {
  await render();
  await click("选择补丁包");
  await act(async () => document.querySelectorAll<HTMLLabelElement>('[role="radiogroup"] label')[1].click());
  await act(async () => document.querySelector<HTMLButtonElement>(".rw-more")!.click());
  await act(async () => document.querySelectorAll<HTMLInputElement>('[name="rw-mode"]')[1].click());
  await click("下一步，核对");
  await click("确认发版并重启");
  expect(submissions()[0]).toMatchObject({ restart: true, serial: true });
  await click("仅重试失败环境");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("部署补丁并重启测试服务");
  await click("确认重试并重启");
  expect(submissions()[1]).toMatchObject({ restart: true, serial: true, rows: [{ envId: "b" }] });
});
it("清空只在有草稿的更多操作里，重新选包默认不重启", async () => {
  await render();
  await click("选择补丁包");
  await act(async () => document.querySelectorAll<HTMLLabelElement>('[role="radiogroup"] label')[1].click());
  expect(button("清空补丁包")).toBeUndefined();
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="更多操作"]')!.click());
  expect(button("单独重启测试环境")).toBeTruthy();
  await click("清空补丁包");
  await click("选择补丁包");
  expect(document.querySelector('[role="radiogroup"] input:checked')?.parentElement?.textContent).toContain("仅发版");
});
it("失败环境被改到另一台服务器后，旧发版单不能重试到新地址", async () => {
  await render();
  await click("选择补丁包");
  await click("下一步，核对");
  await click("确认发版");
  expect(button("仅重试失败环境").disabled).toBe(false);
  await act(async () => {
    client.setQueryData(RELEASE_ENVS_KEY, {
      ...config,
      envs: envs.map((e) => (e.id === "b" ? { ...e, url: envs[0].url } : e)),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(button("仅重试失败环境").disabled).toBe(true);
  expect(document.body.textContent).toContain("服务器地址已变更");
  expect(submissions()).toHaveLength(1);
});
it("从打包进入带入新包，已有草稿需确认，切换历史不丢选择", async () => {
  openReleasePage(zip);
  await render();
  await click("环境a");
  await click("发版记录");
  await click("测试发版");
  expect(button("环境a").getAttribute("aria-pressed")).toBe("true");
  await render(false);
  openReleasePage("D:/out/7620_库存_20261228.zip");
  await render();
  await click("保留原草稿");
  expect(document.querySelector("textarea")?.value).toBe("采购");
});
it("不同环境的单号相同时，只展开选中的一张", async () => {
  for (const e of envs)
    client.setQueryData(
      [...RELEASE_RECENT_KEY, e.id, e.url, e.user],
      [{ vbillcode: "FB01", memo: "说明" + e.id, time: "2026-12-28", status: "执行中", rows: [] }],
    );
  await render();
  await act(async () => document.querySelector<HTMLButtonElement>(".rw-row")!.click());
  expect(document.querySelectorAll(".rw-details")).toHaveLength(1);
  expect(document.querySelector(".rw-details")?.textContent).toContain("说明a");
});

it("多包先核对环境和重启方式，再按包分配环境，增删不丢已有草稿", async () => {
  await render();
  await click("选择补丁包");
  await click("环境a");
  await click("补充信息");
  calls.mockResolvedValueOnce(["D:/out/7620_库存_20261228.zip"]);
  await click("添加补丁包");
  const files = document.querySelector(".rw-files")!;
  const cards = document.querySelector(".rw-cards")!;
  expect(cards.compareDocumentPosition(files) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(document.querySelector(".rw-inputs")).toBeTruthy();
  expect(document.querySelector<HTMLSelectElement>(".rw-dest select")?.value).toBe("a");
  expect(document.querySelector(".rw-form footer")?.textContent).toContain("仅发版");
  await act(async () => cards.querySelectorAll("label")[1].click());
  expect(document.querySelector(".rw-form footer")?.textContent).toContain("发版并重启");
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label^="移除 7620"]')!.click());
  expect(button("环境a").getAttribute("aria-pressed")).toBe("true");
  expect(document.querySelector(".rw-cards :checked")?.parentElement?.textContent).toContain("发版并重启");
  expect(submissions()).toHaveLength(0);
});
