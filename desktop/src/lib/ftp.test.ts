import { describe, expect, it } from "vitest";
import { clickSelect, datedDir, groupByDir, picksOf, renderSuffix, transferText, type Transfer } from "./ftp";

describe("FTP", () => {
  it("上传后缀：时间占位符按本机时间替换，其它文字原样保留", () => {
    const now = new Date(2026, 0, 5, 9, 7, 3);
    expect(renderSuffix("_张三_YYYY-MM-DD", now)).toBe("_张三_2026-01-05");
    expect(renderSuffix("_YYYYMMDD_HHmmss", now)).toBe("_20260105_090703");
    expect(renderSuffix("", now)).toBe("");
  });

  const names = ["旧版本", "a.zip", "b.zip", "c.zip"];

  it("点击选择：普通只选一项，Ctrl 切换，Shift 按锚点选范围", () => {
    expect(clickSelect(names, ["a.zip"], 2, 1, { ctrl: false, shift: false })).toEqual(["b.zip"]);
    expect(clickSelect(names, ["a.zip"], 2, 1, { ctrl: true, shift: false })).toEqual(["a.zip", "b.zip"]);
    expect(clickSelect(names, ["a.zip", "b.zip"], 1, 1, { ctrl: true, shift: false })).toEqual(["b.zip"]);
    expect(clickSelect(names, [], 3, 1, { ctrl: false, shift: true })).toEqual(["a.zip", "b.zip", "c.zip"]);
    expect(clickSelect(names, [], 0, 2, { ctrl: false, shift: true })).toEqual(["旧版本", "a.zip", "b.zip"]);
  });

  it("选中项按列表顺序，带上是不是文件夹，不在列表里的丢掉", () => {
    const entries = names.map((name, i) => ({ name, isDir: i === 0, size: 0, modified: null }));
    expect(picksOf(entries, ["b.zip", "旧版本", "gone.zip"])).toEqual([{ name: "旧版本", isDir: true }, { name: "b.zip", isDir: false }]);
  });

  it("今天的目录：默认目录/年-月-日，月日补零，默认目录是根时不出双斜杠", () => {
    expect(datedDir({ root: "/patch" }, new Date(2026, 0, 5))).toBe("/patch/2026-01-05");
    expect(datedDir({ root: "" }, new Date(2026, 11, 30))).toBe("/2026-12-30");
  });

  it("拖进来的路径按目录分组，盘符根目录带反斜杠", () => {
    expect(groupByDir(["D:\\补丁\\a.zip", "D:\\补丁\\旧版本", "D:\\b.zip", "/home/u/c.zip"])).toEqual([
      { dir: "D:\\补丁", names: ["a.zip", "旧版本"] },
      { dir: "D:\\", names: ["b.zip"] },
      { dir: "/home/u", names: ["c.zip"] },
    ]);
  });

  it("传输状态：文件夹显示个数和百分比，单个文件显示大小", () => {
    const t: Transfer = { id: 1, serverId: "s", server: "生产A", direction: "up", name: "旧版本", isDir: true, toDir: "/patch",
      phase: "running", filesDone: 5, filesTotal: 12, skipped: 0, sent: 41, total: 100, msg: "" };
    expect(transferText(t)).toBe("5/12 · 41%");
    expect(transferText({ ...t, filesTotal: 1, sent: 512 * 1024, total: 2 * 1024 * 1024 })).toBe("25%（512 KB/2.0 MB）");
    expect(transferText({ ...t, phase: "failed", msg: "553" })).toBe("失败：553");
  });
});
