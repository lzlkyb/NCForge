import { useCallback, useEffect, useRef, useState } from "react";
import { treeRowId } from "../lib/treeNav";
import { requestTreeRow, clearTreeRow } from "../lib/treeRowReveal";
import { REVEAL_IN_TREE_EVENT } from "../lib/revealInTree";
import { prefersReducedMotion } from "../lib/motionPreference";
import { MOTION } from "../lib/motion";
import { isAppHidden } from "../lib/appVisibility";
import type { RevealMode } from "../lib/treeViewPrefs";

/** 自动定位的防抖：连着点标签时不要每个都展开一遍。 */
const REVEAL_DELAY_MS = 120;

/** 行还没出现在 DOM 里时再等两拍：包索引/展开态可能比这一次 commit 晚一拍。 */
const ROW_WAIT_FRAMES = 2;

interface ScrollRequest {
  path: string;
  /** 自动定位的来源路径（用于「同一文件不再重复定位」）；显式定位为 null。 */
  automaticPath: string | null;
  /** 显式定位才闪一下确认描边；自动定位不闪（见下方 R2）。 */
  explicit: boolean;
  /** 「只选中不滚动」档：选中但不要 scrollIntoView。 */
  scroll: boolean;
  signal: AbortSignal;
}

/**
 * 「打开文件 → 左边展开并滚到那一行」。
 *
 * 三条入口共用：自动定位（受标题栏档位控制）、显式的「在文件树中显示」事件
 * （不受档位影响——用户主动要求定位时说「你关了自动所以不给你定位」是耍赖）、
 * 以及「筛选隐藏了目标」提示条上的动作。
 *
 * 不变量：
 * - 定位 = 展开 + **选中**。只滚不选，按 ↓ 会跳回上一次选中的行；
 * - 自动定位**不改筛选词**（用户输到一半切标签，筛选凭空消失是最刺眼的一类 bug）；
 * - 自动定位不闪描边（IDEA / VS Code 都不做这个动画），只有显式定位给一次确认；
 * - 代码页不可见时不定位，回到代码页时若目标没变再补做一次。
 */
export function useTreeLocate(
  reveal: (path: string, explicit: boolean, signal: AbortSignal) => Promise<string | null>,
  activePath: string | null,
  mode: RevealMode,
  setSelected: (selection: { path: string; isDir: boolean } | null) => void,
  viewActive: boolean,
) {
  const pending = useRef<AbortController>();
  const settledFor = useRef<string | null>(null);
  const [scrollRequest, setScrollRequest] = useState<ScrollRequest>();
  const [notice, setNotice] = useState<string | null>(null);

  const pauseUntilFileChanges = useCallback(() => {
    pending.current?.abort();
    settledFor.current = activePath;
    setNotice(null);
  }, [activePath]);

  const locate = useCallback(
    (path: string, explicit: boolean) => {
      pending.current?.abort();
      const request = new AbortController();
      pending.current = request;
      const { signal } = request;
      const run = async () => {
        if (!path || signal.aborted || path.includes("://")) return;
        const rowPath = await reveal(path, explicit, signal);
        if (!rowPath || signal.aborted) return;
        // 先把「选中」落下去：它是树里唯一的位置真源，滚动只是它的视觉效果。
        setSelected({ path: rowPath, isDir: false });
        setNotice(null);
        // 自动定位记在来源路径上：包结构晚到、索引刷新都不该再滚一次。
        if (!explicit) settledFor.current = path;
        // `select` 档只选中不滚动；显式定位永远滚（用户点了「显示」就是要看见）。
        // 即使不滚动也要发一次请求：目标被筛选挡住时得有人把提示条立起来。
        setScrollRequest({ path: rowPath, automaticPath: explicit ? null : path, explicit, scroll: explicit || mode !== "select", signal });
      };
      const timer = explicit ? undefined : window.setTimeout(() => void run(), REVEAL_DELAY_MS);
      if (explicit) void run();
      return () => {
        window.clearTimeout(timer);
        request.abort();
      };
    },
    [reveal, setSelected, mode],
  );

  // `locate` 的引用会随 `reveal` 变（包结构就绪、索引发布都会让它换新）。放进依赖的话，
  // 一次定位跑到一半就会被 cleanup 中止——表现为「文件已打开，但树没滚过去/没选中」。
  // 所以依赖只认真正的触发条件（文件、档位、可见性），回调本身走 ref 取最新。
  const locateRef = useRef(locate);
  locateRef.current = locate;

  useEffect(() => {
    // 已定位或已手动接管时，等下次文件切换；目标文件没变就不重做。
    if (settledFor.current !== activePath) settledFor.current = null;
    if (!activePath || mode === "off" || !viewActive || settledFor.current === activePath) return;
    return locateRef.current(activePath, false);
  }, [activePath, mode, viewActive]);

  useEffect(() => {
    const h = (e: Event) => {
      settledFor.current = activePath;
      void locateRef.current((e as CustomEvent<string>).detail, true);
    };
    window.addEventListener(REVEAL_IN_TREE_EVENT, h);
    return () => window.removeEventListener(REVEAL_IN_TREE_EVENT, h);
  }, [activePath]);

  useEffect(() => () => pending.current?.abort(), []);

  useEffect(() => {
    if (!scrollRequest || scrollRequest.signal.aborted) return;
    let timer: number | undefined;
    let clearFlash: (() => void) | undefined;
    const attempt = (tries: number) => {
      if (scrollRequest.signal.aborted) return;
      const row = document.getElementById(treeRowId(scrollRequest.path));
      if (!row) {
        if (tries < ROW_WAIT_FRAMES) {
          // 窗口化后大目录只渲染视口附近：点名让对应的那一层把它扩进窗口
          requestTreeRow(scrollRequest.path);
          timer = window.setTimeout(() => attempt(tries + 1), 0);
          return;
        }
        // 行确实不存在：树在，但目标被「只看改动 / 只看问题 / 筛选词」挡住了。
        // 不静默失败——给一条带动作的提示（见 TreeFilterNotice）。
        clearTreeRow(scrollRequest.path);
        if (scrollRequest.automaticPath) settledFor.current = scrollRequest.automaticPath;
        setNotice(scrollRequest.path);
        return;
      }
      if (scrollRequest.scroll) row.scrollIntoView({ block: "nearest" });
      if (!scrollRequest.explicit || prefersReducedMotion() || isAppHidden()) return;
      row.dataset.located = "true";
      clearFlash = () => {
        window.clearTimeout(timer);
        delete row.dataset.located;
        scrollRequest.signal.removeEventListener("abort", clearFlash!);
      };
      timer = window.setTimeout(clearFlash, MOTION.enter);
      scrollRequest.signal.addEventListener("abort", clearFlash, { once: true });
    };
    attempt(0);
    return () => {
      window.clearTimeout(timer);
      clearFlash?.();
    };
  }, [scrollRequest]);

  const locateExplicit = useCallback((path: string) => {
    pending.current?.abort();
    setNotice(null);
    locate(path, true);
  }, [locate]);

  return { pauseUntilFileChanges, notice, dismissNotice: () => setNotice(null), locateExplicit };
}
