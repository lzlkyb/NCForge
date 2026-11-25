import { describe, expect, it, beforeEach } from "vitest";
import { isAutoCompileTarget, mergeFileResult, mergeModuleResult } from "./autoCompile";
import { clearProjectRoots, publishProjectRoots } from "./projectRoots";
import type { CompileResult, ModuleBuildResult } from "./compile";

const result = (over: Partial<CompileResult> = {}): CompileResult => ({
  ok: true,
  durationMs: 1,
  sourceCount: 1,
  errorCount: 0,
  warningCount: 0,
  problems: [],
  jarCount: 3,
  rounds: 1,
  outDir: "C:/work/aier/newar/gl/classes",
  diagnostics: [],
  ...over,
});

describe("isAutoCompileTarget", () => {
  // 归属快照是模块级的：每条用例都从「没有清单」开始，互相不串味
  beforeEach(() => clearProjectRoots());

  it("只认已导入工程内、磁盘上的 .java", () => {
    publishProjectRoots("C:\\work\\aier\\newar", []);
    expect(isAutoCompileTarget("C:\\work\\aier\\newar\\gl\\src\\A.java", "C:\\work\\aier\\newar")).toBe(true);
    expect(isAutoCompileTarget("C:\\work\\aier\\newar\\gl\\p.xml", "C:\\work\\aier\\newar")).toBe(false);
    expect(isAutoCompileTarget("C:\\work\\aier\\newar\\gl\\jdt://x/A.java", "C:\\work\\aier\\newar")).toBe(false);
  });

  it("分隔符 / 大小写 / 根目录尾斜杠都不影响判断", () => {
    publishProjectRoots("C:/work/aier/newar/", []);
    expect(isAutoCompileTarget("c:\\Work\\AIER\\newar\\aim\\src\\B.JAVA", "C:\\work\\aier\\newar")).toBe(true);
  });

  it("共享前缀的兄弟目录不算已导入", () => {
    // `newar-备份` 以 `newar` 开头，但不在导入清单里
    publishProjectRoots("C:\\work\\aier\\newar", []);
    expect(isAutoCompileTarget("C:\\work\\aier\\newar-备份\\gl\\A.java", "C:\\work\\aier\\newar")).toBe(false);
  });

  it("v2：导入清单里的关联工程（工作区之外）也编；清单作废后回到不编", () => {
    publishProjectRoots("C:\\work\\aier\\newar", ["D:\\other\\bill"]);
    expect(isAutoCompileTarget("D:\\other\\bill\\src\\B.java", "C:\\work\\aier\\newar")).toBe(true);
    // 清单之外仍然不编
    expect(isAutoCompileTarget("D:\\other\\eye\\src\\C.java", "C:\\work\\aier\\newar")).toBe(false);
    // 导入弹框移除工程后 invalidateTreeProjects 作废快照：重取期间回落单根
    clearProjectRoots();
    expect(isAutoCompileTarget("D:\\other\\bill\\src\\B.java", "C:\\work\\aier\\newar")).toBe(false);
    // 会话根自己的文件不受影响
    expect(isAutoCompileTarget("C:\\work\\aier\\newar\\gl\\A.java", "C:\\work\\aier\\newar")).toBe(true);
  });

  it("嵌套导入的工程不影响父工程自己的文件", () => {
    publishProjectRoots("C:\\work\\aier\\newar", ["C:\\work\\aier\\newar\\modules\\pminv"]);
    expect(isAutoCompileTarget("C:\\work\\aier\\newar\\modules\\pminv\\pu\\A.java", "C:\\work\\aier\\newar")).toBe(true);
    expect(isAutoCompileTarget("C:\\work\\aier\\newar\\gl\\A.java", "C:\\work\\aier\\newar")).toBe(true);
  });

  it("清单未就绪（没发布 / 会话根已切走）时回落单根：只认会话根", () => {
    // 没发布：v2 之前的单根行为
    expect(isAutoCompileTarget("C:\\work\\aier\\newar\\gl\\A.java", "C:\\work\\aier\\newar")).toBe(true);
    expect(isAutoCompileTarget("D:\\other\\bill\\src\\B.java", "C:\\work\\aier\\newar")).toBe(false);
    // 发布过、但传入的会话根是另一个工作区：旧快照作废，只认新会话根
    publishProjectRoots("C:\\work\\aier\\newar", ["D:\\other\\bill"]);
    expect(isAutoCompileTarget("C:\\work\\other\\gl\\A.java", "C:\\work\\other")).toBe(true);
    expect(isAutoCompileTarget("D:\\other\\bill\\src\\B.java", "C:\\work\\other")).toBe(false);
  });

  it("root 为空时不编", () => {
    publishProjectRoots("C:\\work\\aier\\newar", []);
    expect(isAutoCompileTarget("C:\\work\\aier\\newar\\gl\\A.java", null)).toBe(false);
  });
});

describe("mergeFileResult", () => {
  const err = (file: string, message: string) => ({ severity: "error" as const, file, line: 1, message });

  it("只替换这个文件的问题，别的文件的历史问题要留着", () => {
    const prev = result({
      ok: false,
      errorCount: 3,
      problems: [err("C:/w/A.java", "a1"), err("C:/w/A.java", "a2"), err("C:/w/B.java", "b1")],
    });
    // A 这次编过了
    const next = result({ problems: [] });
    const merged = mergeFileResult(prev, next, ["C:\\w\\a.java"]);
    expect(merged.problems.map((p) => p.message)).toEqual(["b1"]);
    expect(merged.errorCount).toBe(1);
    expect(merged.ok).toBe(false);
  });

  it("新错误替换旧错误，不叠加", () => {
    const prev = result({ problems: [err("C:/w/A.java", "旧的")] });
    const next = result({ problems: [err("C:/w/A.java", "新的")] });
    const merged = mergeFileResult(prev, next, ["C:/w/A.java"]);
    expect(merged.problems.map((p) => p.message)).toEqual(["新的"]);
    expect(merged.errorCount).toBe(1);
    expect(merged.ok).toBe(false);
  });

  it("全清干净时 ok 变回 true", () => {
    const prev = result({ ok: false, errorCount: 1, problems: [err("C:/w/A.java", "x")] });
    const merged = mergeFileResult(prev, result(), ["C:/w/A.java"]);
    expect(merged.problems).toEqual([]);
    expect(merged.ok).toBe(true);
    expect(merged.warningCount).toBe(0);
  });

  it("没有上一轮结果时直接采用本次", () => {
    const next = result({ problems: [err("C:/w/A.java", "x")] });
    expect(mergeFileResult(null, next, ["C:/w/A.java"])).toBe(next);
  });

  it("诊断按身份并集去重：D4 那几条不能因为一次单文件编译就消失", () => {
    const d = { kind: "uncompiled" as const, project: "gl", message: "有源码没产物", file: "C:/w/X.java" };
    const prev = result({ diagnostics: [d] });
    const next = result({ diagnostics: [{ ...d, message: "措辞变了" }] });
    const merged = mergeFileResult(prev, next, ["C:/w/A.java"]);
    expect(merged.diagnostics).toHaveLength(1);
    expect(merged.diagnostics[0].message).toBe("措辞变了");
  });

  // 一批可能跨模块（连续保存了几个目录下的文件），所以替换是按集合算的
  it("一批里只替换这批文件的问题，批次外的历史问题留着", () => {
    const prev = result({
      ok: false,
      errorCount: 3,
      problems: [
        err("C:/w/A.java", "a"),
        err("C:/w/B.java", "b"),
        err("C:/w/C.java", "c"),
      ],
    });
    const next = result({ problems: [err("C:/w/B.java", "b2")] });
    const merged = mergeFileResult(prev, next, ["C:/w/A.java", "C:/w/B.java"]);
    expect(merged.problems.map((p) => p.message).sort()).toEqual(["b2", "c"]);
    expect(merged.errorCount).toBe(2);
  });
});

describe("mergeModuleResult", () => {
  const err = (file: string, message: string) => ({ severity: "error" as const, file, line: 1, message });
  const mod = (name: string, status: ModuleBuildResult["status"]): ModuleBuildResult => ({
    module: name,
    status,
    errorCount: 0,
    warningCount: 0,
    durationMs: 1,
    sourceCount: 1,
    outDir: `C:/w/${name}/classes`,
    cleaned: 0,
    reason: null,
  });
  const root = "C:\\w";

  it("编过的模块替换旧问题，没参与的模块保留", () => {
    const prev = result({
      ok: false,
      errorCount: 2,
      problems: [err("C:/w/gl/src/A.java", "旧 gl"), err("C:/w/aim/src/B.java", "aim")],
      modules: [mod("gl", "failed"), mod("aim", "ok")],
    });
    const next = result({ problems: [], modules: [mod("gl", "ok")] });
    const merged = mergeModuleResult(prev, next, root);
    expect(merged.problems.map((p) => p.message)).toEqual(["aim"]);
    expect(merged.errorCount).toBe(1);
    expect(merged.ok).toBe(false);
    expect(merged.modules?.map((m) => `${m.module}:${m.status}`)).toEqual(["aim:ok", "gl:ok"]);
  });

  it("跳过 / 被阻断不产生新信息，不能抹掉上一轮的错误", () => {
    const prev = result({
      ok: false,
      errorCount: 2,
      problems: [err("C:/w/gl/src/A.java", "gl"), err("C:/w/aim/src/B.java", "aim")],
      modules: [mod("gl", "failed"), mod("aim", "failed")],
    });
    const next = result({
      problems: [],
      modules: [mod("gl", "skipped"), mod("aim", "blocked")],
    });
    const merged = mergeModuleResult(prev, next, root);
    expect(merged.problems.map((p) => p.message).sort()).toEqual(["aim", "gl"]);
    expect(merged.errorCount).toBe(2);
    expect(merged.ok).toBe(false);
  });

  it("诊断只替换重编过的模块，跳过的保留", () => {
    const d = (project: string, message: string) => ({
      kind: "uncompiled" as const,
      project,
      message,
      file: `C:/w/${project}/src/X.java`,
    });
    const prev = result({ diagnostics: [d("gl", "旧"), d("aim", "旧")] });
    const next = result({ diagnostics: [d("gl", "新")], modules: [mod("gl", "ok"), mod("aim", "skipped")] });
    const merged = mergeModuleResult(prev, next, root);
    expect(merged.diagnostics.map((x) => `${x.project}:${x.message}`).sort()).toEqual(["aim:旧", "gl:新"]);
  });

  it("没有上一轮结果时直接用本次；没有模块账本时一个文件都不替换", () => {
    const next = result({ modules: [mod("gl", "ok")] });
    expect(mergeModuleResult(null, next, root)).toBe(next);

    const prev = result({ problems: [err("C:/w/A.java", "a"), err("C:/w/B.java", "b")] });
    const merged = mergeModuleResult(prev, result({ problems: [] }), root);
    expect(merged.errorCount).toBe(2);
  });
});
