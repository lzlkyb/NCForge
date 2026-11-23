// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getCompactPackages,
  getRevealMode,
  getRevealOnOpen,
  setCompactPackages,
  setRevealMode,
  setRevealOnOpen,
  toggleCompactPackages,
  toggleRevealOnOpen,
} from "./treeViewPrefs";

const KEY = "ncforge.tree.compactPackages";
const REVEAL_MODE_KEY = "ncforge.tree.revealMode";
const LEGACY_REVEAL_KEY = "ncforge.tree.revealOnOpen";

beforeEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  setCompactPackages(true);
  setRevealMode("selectScroll");
});

describe("压缩中间包偏好", () => {
  it("默认开，关掉后落盘成 0，再切回来写 1", () => {
    expect(getCompactPackages()).toBe(true);
    setCompactPackages(false);
    expect(getCompactPackages()).toBe(false);
    expect(localStorage.getItem(KEY)).toBe("0");
    toggleCompactPackages();
    expect(getCompactPackages()).toBe(true);
    expect(localStorage.getItem(KEY)).toBe("1");
  });

  it("存储写不进去（隐私模式 / 配额满）时本次会话仍然生效", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    setCompactPackages(false);
    expect(getCompactPackages()).toBe(false);
  });
});

describe("自动定位档位", () => {
  it("默认「选中并滚动」；布尔壳关掉落盘成 off，再开回到上一档", () => {
    expect(getRevealMode()).toBe("selectScroll");
    setRevealOnOpen(false);
    expect(getRevealMode()).toBe("off");
    expect(localStorage.getItem(REVEAL_MODE_KEY)).toBe("off");
    toggleRevealOnOpen();
    expect(getRevealMode()).toBe("selectScroll");
    expect(localStorage.getItem(REVEAL_MODE_KEY)).toBe("selectScroll");
  });

  it("关掉再打开时回到「上次开着的档」，不是无条件回默认", () => {
    setRevealMode("select");
    setRevealOnOpen(false);
    expect(getRevealMode()).toBe("off");
    setRevealOnOpen(true);
    expect(getRevealMode()).toBe("select");
    expect(getRevealOnOpen()).toBe(true);
  });

  // 两个开关各存各的键：改一个不该把另一个也写脏
  it("与压缩中间包互不影响", () => {
    setRevealOnOpen(false);
    expect(getCompactPackages()).toBe(true);
    expect(localStorage.getItem(KEY)).toBeNull();

    setCompactPackages(false);
    expect(getRevealMode()).toBe("off");
    expect(localStorage.getItem(REVEAL_MODE_KEY)).toBe("off");
  });
});

describe("旧键迁移", () => {
  const fresh = async (legacy: string | null, mode: string | null) => {
    vi.resetModules();
    localStorage.clear();
    if (legacy !== null) localStorage.setItem(LEGACY_REVEAL_KEY, legacy);
    if (mode !== null) localStorage.setItem(REVEAL_MODE_KEY, mode);
    return import("./treeViewPrefs");
  };

  it("revealOnOpen=1 → selectScroll，=0 → off", async () => {
    expect((await fresh("1", null)).getRevealMode()).toBe("selectScroll");
    expect((await fresh("0", null)).getRevealMode()).toBe("off");
  });

  it("新键优先，坏值回默认", async () => {
    expect((await fresh("1", "select")).getRevealMode()).toBe("select");
    expect((await fresh(null, "nonsense")).getRevealMode()).toBe("selectScroll");
  });

  it("写新键时清掉旧键，避免以后改回旧值却不生效", async () => {
    const prefs = await fresh("0", null);
    prefs.setRevealMode("select");
    expect(localStorage.getItem(LEGACY_REVEAL_KEY)).toBeNull();
    expect(localStorage.getItem(REVEAL_MODE_KEY)).toBe("select");
  });
});
