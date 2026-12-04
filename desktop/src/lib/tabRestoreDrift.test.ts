import { describe, expect, it } from "vitest";
import { restoreDrifted } from "./tabRestoreDrift";
import type { TabMeta } from "./workspaceSession";

const tab = (path: string): TabMeta => ({
  path, name: path, encoding: "UTF-8", hasBom: false, eol: "LF", mtimeMs: 0,
  dirty: false, eolChanged: false, readOnly: false, readOnlyReason: null, lines: 0, bytes: 0,
});

const snap = ["C:\\w\\A.java", "C:\\w\\B.java", "C:\\w\\C.java"];

describe("restoreDrifted", () => {
  it("只出现恢复目标 / 原有标签时不算干预", () => {
    expect(restoreDrifted([], [tab("C:\\w\\A.java")], snap)).toBe(false);
    expect(restoreDrifted([tab("C:\\w\\A.java")], [tab("C:\\w\\A.java"), tab("C:\\w\\B.java")], snap)).toBe(false);
  });

  it("冒出恢复目标之外的标签就是用户打开了别的文件", () => {
    expect(restoreDrifted([], [tab("C:\\w\\A.java"), tab("C:\\w\\User.java")], snap)).toBe(true);
  });

  it("大小写与斜杠差异不算干预（同一个文件）", () => {
    expect(restoreDrifted([], [tab("c:/W/a.JAVA")], snap)).toBe(false);
  });

  it("恢复开始时已有的标签不算新开", () => {
    expect(restoreDrifted([tab("C:\\w\\before.java")], [tab("C:\\w\\before.java"), tab("C:\\w\\A.java")], snap)).toBe(false);
  });
});
