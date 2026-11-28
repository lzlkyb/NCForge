import { afterEach, describe, expect, it } from "vitest";
import { moduleOf, moduleOfOwned } from "./ncModule";
import { clearProjectRoots, publishProjectRoots } from "./projectRoots";

const ROOT = "C:\\work\\aier\\newar";
const SIBLING = "C:\\work\\aier\\aierhh";

// 归属快照是模块级状态：每条用例之间必须清掉，否则会串味
afterEach(() => clearProjectRoots());

/** `moduleOf` 是单根纯函数，保留它给 `moduleOfOwned` 兜底与已有调用面。 */
describe("moduleOf", () => {
  it("模块目录本身与它下面任意深度都算同一个模块", () => {
    expect(moduleOf(ROOT, `${ROOT}\\bill`)).toBe("bill");
    expect(moduleOf(ROOT, `${ROOT}\\bill\\src\\public`)).toBe("bill");
    expect(moduleOf(ROOT, `${ROOT}\\aim`)).toBe("aim");
  });

  it("正斜杠写法与反斜杠等价（NC 工程里两种都有）", () => {
    expect(moduleOf(ROOT, "C:/work/aier/newar/gl/src")).toBe("gl");
    expect(moduleOf("C:/work/aier/newar/", `${ROOT}\\gl`)).toBe("gl");
  });

  it("工作区根自己不是模块", () => {
    expect(moduleOf(ROOT, ROOT)).toBeNull();
    expect(moduleOf(ROOT, `${ROOT}\\`)).toBeNull();
  });

  it("别的根下的路径不认（单根口径）", () => {
    expect(moduleOf(ROOT, "C:\\w\\lib\\bill\\src")).toBeNull();
  });

  /**
   * 前缀相同不算在里面：`C:\work\aier\newar-备份` 以 `…newar` 开头，
   * 只比前缀会把它当成工作区内的路径，编出一个不存在的模块。
   */
  it("前缀相同的兄弟目录不算", () => {
    expect(moduleOf(ROOT, "C:\\work\\aier\\newar-备份\\bill")).toBeNull();
  });

  it("大小写不敏感（Windows 路径）", () => {
    expect(moduleOf(ROOT, "c:\\WORK\\aier\\NEWAR\\bill")).toBe("bill");
  });

  it("空参数返回 null", () => {
    expect(moduleOf("", `${ROOT}\\bill`)).toBeNull();
    expect(moduleOf(ROOT, "")).toBeNull();
  });
});

describe("moduleOfOwned", () => {
  it("兄弟工程的文件按它自己的根算模块——后端已按归属根编译，前端不能把入口藏了", () => {
    publishProjectRoots(ROOT, [SIBLING]);
    expect(moduleOfOwned(`${SIBLING}\\bill\\src`, ROOT)).toBe("bill");
    expect(moduleOfOwned(`${ROOT}\\gl\\src`, ROOT)).toBe("gl");
    // 只按会话根算会把兄弟工程判成「不属于任何模块」，编译入口因此被藏起来
    expect(moduleOf(ROOT, `${SIBLING}\\bill\\src`)).toBeNull();
  });

  it("清单还没就绪时回落会话根，老行为不变", () => {
    expect(moduleOfOwned(`${ROOT}\\gl`, ROOT)).toBe("gl");
    expect(moduleOfOwned("C:\\w\\lib\\bill\\src", ROOT)).toBeNull();
  });

  it("嵌套工程取最长匹配的根", () => {
    const nested = `${ROOT}\\modules\\pminv`;
    publishProjectRoots(ROOT, [nested]);
    expect(moduleOfOwned(`${nested}\\bill\\src`, ROOT)).toBe("bill");
  });

  it("不在任何工程里的路径返回 null", () => {
    publishProjectRoots(ROOT, [SIBLING]);
    expect(moduleOfOwned("D:\\elsewhere\\bill", ROOT)).toBeNull();
    expect(moduleOfOwned(SIBLING, ROOT)).toBeNull();
  });

  it("空参数返回 null", () => {
    expect(moduleOfOwned("", ROOT)).toBeNull();
    expect(moduleOfOwned(`${ROOT}\\bill`, null)).toBeNull();
  });
});
