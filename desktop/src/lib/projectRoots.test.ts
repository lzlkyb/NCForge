import { afterEach, describe, expect, it } from "vitest";
import {
  clearProjectRoots,
  isSameRoot,
  knownProjectRoots,
  owningRoot,
  publishProjectRoots,
  targetProjectRoot,
} from "./projectRoots";

const WS = "C:\\work\\aier\\newar";
const BILL = "D:\\other\\bill";

describe("owningRoot", () => {
  afterEach(() => clearProjectRoots());

  it("没有快照时回落单根：只认会话根（v2 之前的行为）", () => {
    expect(owningRoot("C:\\work\\aier\\newar\\gl\\A.java", WS)).toBe(WS);
    expect(owningRoot("D:\\other\\bill\\hotspot\\B.java", WS)).toBeNull();
  });

  it("发布清单后：清单内多根都认，清单外不认", () => {
    publishProjectRoots(WS, [BILL]);
    expect(owningRoot("C:\\work\\aier\\newar\\gl\\A.java", WS)).toBe(WS);
    expect(owningRoot("D:\\other\\bill\\hotspot\\B.java", WS)).toBe(BILL);
    expect(owningRoot("D:\\other\\eye\\C.java", WS)).toBeNull();
  });

  it("最长匹配：嵌套导入的工程归更具体的根", () => {
    const nested = "C:\\work\\aier\\newar\\modules\\pminv";
    publishProjectRoots(WS, [nested]);
    expect(owningRoot("C:\\work\\aier\\newar\\modules\\pminv\\pu\\A.java", WS)).toBe(nested);
    // 父工程自己的文件仍归父工程
    expect(owningRoot("C:\\work\\aier\\newar\\gl\\A.java", WS)).toBe(WS);
  });

  it("路径就是根自身也算归属", () => {
    publishProjectRoots(WS, [BILL]);
    expect(owningRoot(WS, WS)).toBe(WS);
    expect(owningRoot(BILL, WS)).toBe(BILL);
  });

  it("共享前缀的兄弟目录不算（newar-备份）", () => {
    publishProjectRoots(WS, []);
    expect(owningRoot("C:\\work\\aier\\newar-备份\\gl\\A.java", WS)).toBeNull();
  });

  it("大小写 / 分隔符 / 尾斜杠都不影响归属", () => {
    publishProjectRoots("c:/work/aier/newar/", ["d:\\OTHER\\Bill"]);
    expect(owningRoot("C:\\Work\\AIER\\Newar\\gl\\A.java", WS)).not.toBeNull();
    expect(owningRoot("d:/other/bill/hotspot/B.java", WS)).not.toBeNull();
  });

  it("清单作废后回到单根；会话根切走后旧快照作废", () => {
    publishProjectRoots(WS, [BILL]);
    expect(owningRoot("D:\\other\\bill\\hotspot\\B.java", WS)).toBe(BILL);
    clearProjectRoots();
    expect(owningRoot("D:\\other\\bill\\hotspot\\B.java", WS)).toBeNull();
    // 快照还在，但传入的会话根是另一个工作区
    publishProjectRoots(WS, [BILL]);
    const other = "C:\\work\\other";
    expect(owningRoot("C:\\work\\other\\gl\\A.java", other)).toBe(other);
    expect(owningRoot("D:\\other\\bill\\hotspot\\B.java", other)).toBeNull();
  });

  it("sessionRoot / path 为空 → null", () => {
    publishProjectRoots(WS, [BILL]);
    expect(owningRoot("", WS)).toBeNull();
    expect(owningRoot("C:\\work\\aier\\newar\\gl\\A.java", null)).toBeNull();
    expect(owningRoot("C:\\work\\aier\\newar\\gl\\A.java", undefined)).toBeNull();
  });
});

describe("knownProjectRoots", () => {
  afterEach(() => clearProjectRoots());

  it("快照匹配时返回去重后的清单，会话根兜底在最前", () => {
    publishProjectRoots(WS, [BILL, WS, BILL.toLowerCase()]);
    expect(knownProjectRoots(WS)).toEqual([WS, BILL]);
  });

  it("没有快照 / 快照属于别的会话根 → 只有会话根", () => {
    expect(knownProjectRoots(WS)).toEqual([WS]);
    publishProjectRoots(WS, [BILL]);
    expect(knownProjectRoots("C:\\work\\other")).toEqual(["C:\\work\\other"]);
    expect(knownProjectRoots(null)).toEqual([]);
  });
});

describe("isSameRoot", () => {
  it("大小写 / 分隔符 / 尾斜杠不敏感", () => {
    expect(isSameRoot("C:\\W\\newar", "c:/w/newar/")).toBe(true);
    expect(isSameRoot("C:\\w\\newar", "C:\\w\\newar-备份")).toBe(false);
    expect(isSameRoot("C:\\w\\newar", null)).toBe(false);
    expect(isSameRoot("", "C:\\w\\newar")).toBe(false);
  });
});

describe("targetProjectRoot（启动配置跟着焦点文件所属工程走）", () => {
  afterEach(() => clearProjectRoots());

  it("焦点文件在导入工程里 → 那个工程；否则回落会话根", () => {
    publishProjectRoots(WS, [BILL]);
    expect(targetProjectRoot({ root: WS, activePath: "D:\\other\\bill\\hotspot\\B.java" })).toBe(BILL);
    expect(targetProjectRoot({ root: WS, activePath: "C:\\work\\aier\\newar\\gl\\A.java" })).toBe(WS);
    // 没有焦点文件 / 焦点文件不在任何工程里（清单外的散放文件）→ 会话根
    expect(targetProjectRoot({ root: WS, activePath: null })).toBe(WS);
    expect(targetProjectRoot({ root: WS, activePath: "D:\\other\\eye\\C.java" })).toBe(WS);
    expect(targetProjectRoot({ root: null, activePath: null })).toBeNull();
  });

  it("嵌套导入取最长匹配：子工程的文件归子工程", () => {
    const nested = "C:\\work\\aier\\newar\\modules\\pminv";
    publishProjectRoots(WS, [nested]);
    expect(targetProjectRoot({ root: WS, activePath: `${nested}\\pu\\A.java` })).toBe(nested);
  });
});
