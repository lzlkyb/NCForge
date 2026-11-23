import { useSyncExternalStore } from "react";

/**
 * 文件树的显示偏好保存在本机。已有选择优先，未保存视图偏好时使用包视图。
 *
 * - `compactPackages`：`com → aier → erp` 这种「只有一个子目录」的链条压成一行
 *   （对标 IDEA Compact Middle Packages / Eclipse Flat）；
 * - `revealMode`：右边打开文件时左边怎么跟随（见下）；
 * - `ncStructure`：NC 结构视图，业务组件模块的 `src` 层摊平（默认**关**：
 *   它依赖 `manifest.xml`，没有登记表的工程开了也不会有任何变化）。
 */
function createPref(key: string, def = true) {
  const read = () => {
    try {
      // 只认明确的那一个值：默认开的认 "0" 为关，默认关的认 "1" 为开，
      // 键不存在或被改坏都回默认，不把垃圾值当成「反默认」
      return def
        ? localStorage.getItem(key) !== "0"
        : localStorage.getItem(key) === "1";
    } catch {
      return def;
    }
  };
  let value = read();
  const listeners = new Set<() => void>();
  const get = () => value;
  const set = (on: boolean) => {
    if (on === value) return;
    value = on;
    try {
      localStorage.setItem(key, on ? "1" : "0");
    } catch {
      // 隐私模式 / 存储满：本次会话仍生效，下次启动回默认
    }
    for (const l of listeners) l();
  };
  const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  };
  return { get, set, subscribe };
}

const compactPref = createPref("ncforge.tree.compactPackages");
const ncStructurePref = createPref("ncforge.tree.ncStructure", false);

/**
 * 自动定位三档（对齐 VS Code `explorer.autoReveal`）：
 *
 * - `off`：不动树；显式「在文件树中显示」仍可用；
 * - `select`：展开祖先并**选中**目标行，但不滚动（`focusNoScroll`）；
 * - `selectScroll`（默认）：展开 + 选中 + 需要时滚到可见。
 *
 * 旧键 `ncforge.tree.revealOnOpen`（"1"/"0"）只迁移一次：`1 → selectScroll`、
 * `0 → off`。写入新键时顺手删旧键，免得以后有人改回旧值却发现不生效。
 */
export type RevealMode = "off" | "select" | "selectScroll";

const REVEAL_MODE_KEY = "ncforge.tree.revealMode";
const LEGACY_REVEAL_KEY = "ncforge.tree.revealOnOpen";

function createRevealModePref() {
  const read = (): RevealMode => {
    try {
      const raw = localStorage.getItem(REVEAL_MODE_KEY);
      if (raw === "off" || raw === "select" || raw === "selectScroll") return raw;
      const legacy = localStorage.getItem(LEGACY_REVEAL_KEY);
      if (legacy === "0") return "off";
      if (legacy === "1") return "selectScroll";
    } catch {
      // 隐私模式 / 存储被禁：用默认档
    }
    return "selectScroll";
  };
  let value = read();
  // 「上次开着的档」：标题栏图标关掉再打开时回到这一档，而不是无条件回默认。
  let lastEnabled: RevealMode = value === "off" ? "selectScroll" : value;
  const listeners = new Set<() => void>();
  const set = (next: RevealMode) => {
    if (next !== "off") lastEnabled = next;
    if (next === value) return;
    value = next;
    try {
      localStorage.setItem(REVEAL_MODE_KEY, next);
      localStorage.removeItem(LEGACY_REVEAL_KEY);
    } catch {
      // 本次会话仍生效，下次启动回默认
    }
    for (const l of listeners) l();
  };
  const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  };
  return { get: () => value, set, subscribe, lastEnabled: () => lastEnabled };
}

const revealModePref = createRevealModePref();

export const getCompactPackages = compactPref.get;
export const setCompactPackages = compactPref.set;
export const toggleCompactPackages = () => compactPref.set(!compactPref.get());
export function useCompactPackages(): boolean {
  return useSyncExternalStore(compactPref.subscribe, compactPref.get);
}

export const getRevealMode = revealModePref.get;
export const setRevealMode = revealModePref.set;
export function useRevealMode(): RevealMode {
  return useSyncExternalStore(revealModePref.subscribe, revealModePref.get);
}

/** 布尔壳：供只想「开/关」的调用方与旧测试使用。 */
export const getRevealOnOpen = () => revealModePref.get() !== "off";
export const setRevealOnOpen = (on: boolean) => {
  const mode = revealModePref.get();
  revealModePref.set(on ? (mode === "off" ? revealModePref.lastEnabled() : mode) : "off");
};
export const toggleRevealOnOpen = () => setRevealOnOpen(revealModePref.get() === "off");
export function useRevealOnOpen(): boolean {
  return useRevealMode() !== "off";
}

export const setNcStructure = ncStructurePref.set;
export const toggleNcStructure = () => ncStructurePref.set(!ncStructurePref.get());
export function useNcStructure(): boolean {
  return useSyncExternalStore(ncStructurePref.subscribe, ncStructurePref.get);
}

const packagePref = createPref("ncforge.tree.packageView");
export const setPackageView = packagePref.set;
export const togglePackageView = () => packagePref.set(!packagePref.get());
export function usePackageView(): boolean {
  return useSyncExternalStore(packagePref.subscribe, packagePref.get);
}

const svnAuthorPref = createPref("ncforge.tree.svnAuthor");
export const toggleSvnAuthor = () => svnAuthorPref.set(!svnAuthorPref.get());
export function useSvnAuthor(): boolean {
  return useSyncExternalStore(svnAuthorPref.subscribe, svnAuthorPref.get);
}
