import { describe, expect, it, vi } from "vitest";

vi.mock("./tauri", () => ({ invoke: vi.fn(), listen: vi.fn(async () => () => {}) }));

import { newReleaseRow, releaseErrorText, resolveReleaseEnv, statusTone, waitText } from "./release";
import { IpcError } from "./ipcError";

describe("发版连接器的纯函数", () => {
  it("新行默认两套系统，按「清单号_描述_日期.zip」预填清单号", () => {
    expect(newReleaseRow("D:\\p\\7691_改造_20261223.zip")).toEqual({
      path: "D:\\p\\7691_改造_20261223.zip", scope: 1, questionid: "7691", tester: "", note: "",
    });
    expect(newReleaseRow("D:/p/改造_20261223.zip").questionid).toBe("");
  });

  it("状态文字粗分色调，不认识的中性", () => {
    expect(statusTone("已发版上线")).toBe("ok");
    expect(statusTone("执行成功")).toBe("ok");
    expect(statusTone("审批不通过")).toBe("bad");
    expect(statusTone("执行失败")).toBe("bad");
    expect(statusTone("已回滚")).toBe("bad");
    expect(statusTone("已提交，待审批")).toBe("warn");
    expect(statusTone("审批通过")).toBeUndefined();
    expect(statusTone("未执行")).toBeUndefined();
  });

  it("等待文字：进行中用总时长，完成用各自用时", () => {
    expect(waitText({ label: "主系统", phase: "down", doneMs: null }, 72_000)).toBe("主系统：已停止，等待启动 1 分 12 秒");
    expect(waitText({ label: "主系统", phase: "up", doneMs: 221_000 }, 300_000)).toBe("主系统用时 3 分 41 秒");
    expect(waitText({ label: "副系统", phase: "notDown", doneMs: 121_000 }, 121_000)).toContain("可能没有重启");
  });

  it("环境选择：选中的已删除就退回上次使用，再退回第一个", () => {
    const envs = {
      envs: [
        { id: "b", name: "测试", url: "http://h", user: "u", hasSecret: true },
        { id: "c", name: "预发", url: "http://h2", user: "u", hasSecret: false },
      ],
      active: "b",
    };
    expect(resolveReleaseEnv(envs, "c")).toBe("c");
    expect(resolveReleaseEnv(envs, "gone")).toBe("b");
    expect(resolveReleaseEnv({ ...envs, active: null }, "gone")).toBe("b");
    expect(resolveReleaseEnv({ envs: [], active: null }, "gone")).toBe("");
  });

  it("后端的中文报错原样显示，带上建议", () => {
    const e = new IpcError({ code: "release.secretUnreadable", class: "environment", detail: "密钥解不开", hint: "请重新填写密钥" });
    expect(releaseErrorText(e)).toBe("密钥解不开（请重新填写密钥）");
    const rejected = new IpcError({ code: "release.rejected", class: "data", detail: "签名校验失败" });
    expect(releaseErrorText(rejected)).toBe("签名校验失败");
  });
});
