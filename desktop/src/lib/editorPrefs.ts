// 编辑器偏好：字号 / 字体 / 换行 / 缩进 / 小地图 / 粘性滚动 / 错误内联 / 自动保存。
//
// 放 localStorage 而不是 AppConfig：这些是**本机显示习惯**，不该跟着配置导入导出
// 跑到同事机器上（`config_io` 的白名单也不含它们）。按工作区不隔离——同一个人
// 换工程不该重新调一遍字号。
//
// 与 keymap 同一套范式：模块级读缓存 + 事件通知（`useSyncExternalStore` 订阅），
// 不引入 React Context，编辑器（非 React 的 Monaco 实例）也能直接读。
import { useSyncExternalStore } from "react";
import { codeFontFamilyOf } from "./fonts";

const KEY = "ncforge-editor-prefs";
export const PREFS_EVENT = "ncforge-editor-prefs-change";

export interface EditorPrefs {
  fontSize: number;
  /** 空串 = 用默认字体栈。 */
  fontFamily: string;
  /**
   * 字体连字（`!=` 渲染成 ≠ 一类）。默认关：连字改变字形宽度，光标落在符号附近会有
   * 1px 级横向抖动；NC 代码里 `!=` / `->` 出现频率高，精确性优先于观感。
   */
  ligatures: boolean;
  wordWrap: boolean;
  /** 缩进宽度（空格数）。 */
  tabSize: number;
  /** true = 用空格缩进；NC 代码是制表符，默认 false。 */
  insertSpaces: boolean;
  minimap: boolean;
  stickyScroll: boolean;
  /** 行尾内联显示诊断（Error Lens）。 */
  errorLens: boolean;
  /** 停止输入后自动保存。默认关：NC 代码常在调试中途保存，自动落盘会打断「改一半就编译」的节奏。 */
  autoSave: boolean;
  autoSaveDelayMs: number;
  /** 保存（Ctrl+S / 自动保存）前先格式化 Java 文件。默认关：格式化会重排整份文件，不是所有人都想要。 */
  formatOnSave: boolean;
  /**
   * 保存前先整理导入（清掉没用的、补上缺的）。默认关，但**早于**格式化执行：
   * 顺序反过来的话，格式化会在旧 import 块上排好版，紧接着整理导入又把这块改掉。
   */
  organizeImportsOnSave: boolean;
  /**
   * 提取参数（Ctrl+Alt+P）的范围。默认 false = 窄档：只放字面量和 static final 常量；
   * true = 宽档：再放字段等不依赖方法局部状态的引用。放宽后搬到调用点的含义可能与原处不同，所以默认关。
   */
  extractParamWide: boolean;
  inlayHints: boolean;
  pasteImports: boolean;
}

export const DEFAULT_PREFS: EditorPrefs = {
  fontSize: 13,
  fontFamily: "",
  ligatures: false,
  wordWrap: false,
  tabSize: 4,
  insertSpaces: false,
  minimap: false,
  stickyScroll: true,
  errorLens: true,
  autoSave: false,
  autoSaveDelayMs: 2000,
  formatOnSave: false,
  organizeImportsOnSave: false,
  extractParamWide: false,
  inlayHints: false,
  pasteImports: true,
};

let cache: EditorPrefs = load();
let lastWriteSucceeded = true;
const listeners = new Set<() => void>();

function load(): EditorPrefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<EditorPrefs>;
    // 逐字段合并：老版本存下来的对象缺字段时，用默认值补齐而不是整体失效
    return { ...DEFAULT_PREFS, ...parsed };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function getEditorPrefs(): EditorPrefs {
  return cache;
}

export function setEditorPrefs(patch: Partial<EditorPrefs>): boolean {
  const next = { ...cache, ...patch };
  const changed = !(Object.keys(patch) as (keyof EditorPrefs)[]).every((k) => cache[k] === next[k]);
  // Retry an identical value only after a failed write; otherwise keep no-op updates cheap.
  if (!changed && lastWriteSucceeded) return true;
  cache = next;
  let stored = true;
  try {
    localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {
    // Keep the existing session-only fallback; settings must disclose that it was not persisted.
    stored = false;
  }
  if (changed) {
    window.dispatchEvent(new Event(PREFS_EVENT));
    listeners.forEach((l) => l());
  }
  lastWriteSucceeded = stored;
  return stored;
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/** React 侧订阅（设置页用）。 */
export function useEditorPrefs(): EditorPrefs {
  return useSyncExternalStore(subscribe, getEditorPrefs, getEditorPrefs);
}

/**
 * Monaco 的 `updateOptions` 片段：只映射与选项有关的字段。
 *
 * 大文件（`isHeavyFile`：> 2000 行或 > 2 MB，两条线取或）降级矩阵——哪些必须关、哪些可以商量：
 *
 * | 选项 | heavy | 理由 |
 * |---|---|---|
 * | `quickSuggestions` | 关 | 逐字触发会重复请求语言服务。`.` 触发与 Ctrl+Space 保留 |
 * | `wordBasedSuggestions` | 关 | 本地词频扫描会遍历整份文件，保留语言服务的语义候选 |
 * | `folding` | 关 | 折叠要算全文区域，超大文件每次改动都重算 |
 * | `minimap` | 关 | 缩略图要按全文行渲染，纯浪费 |
 * | `bracketPairColorization` | 关 | 括号配对要扫全文 |
 * | `guides.bracketPairs` | 关 | 引线逐行画，滚动时重画整屏 |
 * | `inlayHints` | 关 | 每次视口变化都问 provider 要提示 |
 * | `stickyScroll` | 关 | 原生粘性滚动按全文算作用域；Java 另有 `javaStickyScope` 自研版 |
 *
 * 反过来，`guides.indentation` 这类「只画可见行」的项不进降级——省不下什么还丢功能。
 */
export function monacoOptionsOf(p: EditorPrefs, heavy = false, java = false): Record<string, unknown> {
  return {
    ...codeDisplayOptionsOf(p),
    wordWrap: p.wordWrap ? "on" : "off",
    tabSize: p.tabSize,
    insertSpaces: p.insertSpaces,
    minimap: { enabled: p.minimap && !heavy, showSlider: "mouseover" },
    stickyScroll: { enabled: p.stickyScroll && !heavy && !java, maxLineCount: 1 },
    bracketPairColorization: { enabled: !heavy },
    // 缩进参考线是 Monaco 默认（`editorOptions.js:2143` `indentation: true`），这里显式写出来；
    // 括号对引线默认是关的（`:2140` `bracketPairs: false`），不开的话 B1 的六档括号色只在
    // 光标所在对上有反应，看不到块边界。大文件（heavy）连引线也关：一次滚动要重画整屏。
    guides: {
      indentation: true,
      highlightActiveIndentation: true,
      bracketPairs: !heavy,
      bracketPairsHorizontal: "active",
      highlightActiveBracketPair: true,
    },
    folding: !heavy,
    inlayHints: { enabled: p.inlayHints && !heavy ? "on" : "off" },
    // 矩形（列）选择：零渲染成本，只在按住 Alt+Shift 拖拽时走另一套光标逻辑。
    // 不开的话 Monaco 默认是 false，`Ctrl+Shift+Alt+方向键` 加不出竖直多光标。
    columnSelection: true,
    // 只关「输入即弹」，`.` 触发与 Ctrl+Space 保留：NC 的巨型类文件还要改字段，全关等于没补全
    // （Eclipse 的 scalable editor 是大文件直接全关，这里不跟）。补全贵在每次按键都请求。
    quickSuggestions: !heavy,
    wordBasedSuggestions: heavy ? "off" : "currentDocument",
  };
}

/** Shared by Java and SQL; SQL keeps its own wrapping and editing behavior. */
export function codeDisplayOptionsOf(p: Pick<EditorPrefs, "fontSize" | "fontFamily"> & { ligatures?: boolean }) {
  return { fontSize: p.fontSize, lineHeight: Math.round(p.fontSize * 1.62),
    fontFamily: codeFontFamilyOf(p.fontFamily), fontWeight: "400", fontLigatures: p.ligatures ?? false };
}
