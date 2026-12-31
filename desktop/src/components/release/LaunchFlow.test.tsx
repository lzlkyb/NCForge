// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RELEASE_ENVS_KEY } from "../../hooks/useReleaseEnvs";
import { SERVERS_KEY, forgetDirs } from "../../hooks/useFtp";
import { IpcError } from "../../lib/ipcError";
import { invoke } from "../../lib/tauri";
import { openReleasePage } from "../../lib/releaseJump";
import { historyKey, type LaunchRecord } from "../../lib/launch";
import type { FtpServer, TransferRequest } from "../../lib/ftp";
import { FtpTab } from "../ftp/FtpTab";
import ReleaseTab from "./ReleaseTab";

vi.mock("../../lib/tauri", () => ({ invoke: vi.fn(), listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }) }));
vi.mock("../../hooks/usePrefersReducedMotion", () => ({ usePrefersReducedMotion: () => true }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const server: FtpServer = { id: "p", name: "项目", user: "ftp", passwordDpapi: "*", root: "/patch", host: "demo.invalid",
  port: 22, protocol: "sftp", localDir: "D:/local", encoding: "auto", fingerprint: "test", uploadSuffix: "", todayDir: true, quickTarget: "today" };
const file = { name: "7510_采购.zip", path: "D:/7510_采购.zip", issue: "7510", sha: "a", size: 150, note: "采购" };
const other = { ...file, name: "另一份.zip", path: "D:/另一份.zip", sha: "b", note: "退货" };
const test: LaunchRecord = { file, env: "测试 A", at: 10000, ok: true, detail: "已提交", submission: null };
const done: LaunchRecord = { ...test, submission: { project: server.id, author: "开发", remote: "/patch/a.zip", sources: [] } };
const calls = vi.mocked(invoke);
const commands = (name: string) => calls.mock.calls.filter(([cmd]) => cmd === name).map(([, args]) => args);
const click = (selector: string) => act(async () => document.querySelector<HTMLElement>(selector)!.click());
const button = (text: string) => [...document.querySelectorAll("button")].find(b => b.textContent?.trim() === text)!;
const press = (text: string) => act(async () => button(text).click());
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
let client: QueryClient;
let root: Root;
let records: LaunchRecord[];
let submissions: string[];
let fail: string;
let moved: boolean;
const render = async (s?: FtpServer, files = true) => {
  await act(async () => root.render(<QueryClientProvider client={client}>
    {s ? <FtpTab server={s} files={files} policy="ask" path="/patch/2026-12-31" /> : <ReleaseTab />}
  </QueryClientProvider>));
  await settle();
};
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  client.setQueryData(RELEASE_ENVS_KEY, { envs: [], serial: false });
  client.setQueryData(SERVERS_KEY, { servers: [server], conflict: "ask" });
  records = [test];
  submissions = [];
  fail = "";
  moved = false;
  localStorage.clear();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  calls.mockReset().mockImplementation(async (cmd, payload) => {
    const args = payload as { path: string; input: LaunchRecord; req: TransferRequest };
    if (cmd === "launch_history") return records;
    if (cmd === "launch_inspect") return args.path === other.path || (moved && args.path === file.path) ? other : file;
    if (cmd === "launch_submit") {
      submissions.push(args.input.file.sha);
      if (moved && args.input.file.path === file.path) throw new IpcError({ code: "launch.changed", class: "input", detail: file.name + " 版本不一致" });
      if (fail === args.input.file.sha) throw new Error("上传失败");
      const result = { ...done, file: args.input.file };
      records = [result, ...records];
      return result;
    }
    if (cmd === "release_pick_zips") return [file.path, other.path];
    if (cmd === "release_recent" || cmd === "ftp_transfers") return [];
    if (cmd === "release_submit") return [{ ok: true, envId: "a", name: "测试 A", artifacts: [file], msg: "提交成功" }];
    if (cmd === "pick_file") return "D:/new.zip";
    if (cmd === "ftp_pick_files") return ["D:/a/test.zip", "D:/b/test.zip"];
    if (cmd === "ftp_local_list" || cmd === "ftp_list") return { path: args.path, parent: null,
      entries: ["a.zip", "a.zip.json", "ignore.txt"].map(name => ({ name, size: 150, modified: null, isDir: false })) };
    if (cmd === "ftp_ensure_dir" || cmd === "ftp_enqueue") return [];
    if (cmd === "ftp_conflicts") return args.req.direction === "down" ? [] : [{ rel: "test.zip", size: 11, existingSize: 10 }];
    if (cmd === "pick_folder") return "D:/out";
    throw new Error(cmd);
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  document.body.replaceChildren();
});

it("跨环境同包只交一次，失败及已提交的版本不可选，用户确认后才上传", async () => {
  records = [test, { ...test, env: "测试 B" }, { ...test, ok: false }, { ...test, file: other }, { ...done, file: other }];
  client.setQueryData(historyKey, records);
  await render();
  await press("发版记录");
  await click('.la-seg button:nth-child(2)');
  expect(document.querySelectorAll(".la-row input:disabled")).toHaveLength(2);
  await click(".la-heading input");
  expect(document.body.textContent).toContain("已合并 1 条");
  await click(".la-foot .ui-button");
  expect(document.querySelectorAll(".la-file")).toHaveLength(1);
  expect(document.body.textContent).toContain("测试 A、测试 B");
  expect(submissions).toEqual([]);
  await press("确认提交");
  expect(submissions).toEqual(["a"]);
  expect(document.body.textContent).toContain("已提交，等待管理员汇总上线");
  expect(commands("release_submit")).toEqual([]);
});

it("版本变更时不能加入，重新定位并核对原包后才可选中", async () => {
  moved = true;
  client.setQueryData(historyKey, records);
  await render();
  await press("上线提交");
  await press("从测试发版记录选择");
  await click(".la-row:not(.la-heading) input");
  expect(document.body.textContent).toContain("版本不一致");
  expect(button("添加到上线提交").disabled).toBe(true);
  await press("重新定位");
  await press("添加到上线提交");
  await press("确认提交");
  expect(commands("launch_submit")[0]).toMatchObject({ input: { file: { sha: "a", path: "D:/new.zip", issue: "7510" } } });
});

it("测试发版成功后带入原包，不会自动上传", async () => {
  client.setQueryData(RELEASE_ENVS_KEY, { envs: [{ id: "a", name: "测试 A", hasSecret: true, url: "https://example.invalid", user: "开发" }], serial: false });
  openReleasePage(file.path, false, "出包说明");
  await render();
  expect(document.querySelector("textarea")?.value).toBe("出包说明");
  await press("下一步，核对");
  await press("确认发版");
  await click(".rw-result .rw-actions button:last-child");
  expect(document.querySelector(".la-file")?.textContent).toContain(file.name);
  expect(submissions).toEqual([]);
});

it("无测试环境时可从打包带入说明，部分失败只重试剩余 ZIP", async () => {
  openReleasePage(file.path, true, "打包说明");
  await render();
  expect(document.querySelector("textarea")?.value).toBe("打包说明");
  await press("添加本地包");
  fail = "b";
  await press("确认提交");
  expect(document.querySelectorAll(".la-file")).toHaveLength(1);
  expect(document.body.textContent).not.toContain("重新定位");
  fail = "";
  await press("确认提交");
  expect(submissions).toEqual(["a", "b", "b"]);
});

it("核对后原包被替换，提交时可重新定位同一版本", async () => {
  openReleasePage(file.path, true, "打包说明");
  await render();
  moved = true;
  await press("确认提交");
  await press("重新定位");
  await press("确认提交");
  expect(commands("launch_submit")[1]).toMatchObject({ input: { file: { path: "D:/new.zip", sha: "a" } } });
});

it("切换到发版记录再回来仍使用手填提交人", async () => {
  openReleasePage(file.path, true, "打包说明");
  await render();
  const input = document.querySelector<HTMLInputElement>(".la-author input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "张三");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("发版记录");
  await click(".rw-tabs button:nth-child(2)");
  await press("确认提交");
  expect(commands("launch_submit")[0]).toMatchObject({ input: { author: "张三" } });
});

it("多目录同名确认逐组展示，修改主机和默认目录后不复用旧路径", async () => {
  await render(server);
  await click(".ftp-dated");
  await press("按选择继续");
  await press("按选择继续");
  expect(commands("ftp_enqueue")).toMatchObject([{ req: { fromDir: "D:/a" } }, { req: { fromDir: "D:/b" } }]);
  forgetDirs(client, server.id);
  await render({ ...server, host: "other.invalid", root: "/other", localDir: "D:/new" });
  expect(commands("ftp_list").slice(-1)[0]).toMatchObject({ path: "/other" });
  expect(commands("ftp_local_list").slice(-1)[0]).toMatchObject({ path: "D:/new" });
});

it("上线目录只展示 ZIP，批量下载附带同名说明", async () => {
  await render(server, false);
  expect(document.querySelectorAll("label.la-dir")).toHaveLength(1);
  await click(".la-heading input");
  await press("批量下载");
  expect(commands("ftp_enqueue")).toMatchObject([{ req: { direction: "down", toDir: "D:/out", picks: [{name:"a.zip"},{name:"a.zip.json"}] } }]);
});
