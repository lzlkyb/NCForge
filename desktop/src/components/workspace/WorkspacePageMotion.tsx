import { useLayoutEffect, useRef, type RefObject } from "react";
import { useAppHidden } from "../../lib/appVisibility";
import { usePrefersReducedMotion } from "../../hooks/usePrefersReducedMotion";
import { MOTION } from "../../lib/motion";

/**
 * 切页过渡：新画面从底色里浮现。
 *
 * 为什么不是给内容层做 opacity：
 * 两个面（`#wb-code-surface` / `#wb-document-surface`）叠在 `.wb-surface-stack`
 * 的同一格上，里面有 Monaco、结果网格、日志流水。对这些容器做 opacity 动画会把
 * 整块画布提升成合成层，140ms 内文字走的是合成后的位图（发虚），大表格每帧重绘。
 * 所以只动一层纯色遮罩 `.wb-page-veil`：内容不动、不重排、不进合成层。
 *
 * 遮罩盖哪一层决定哪种「跳」被藏住。每页骨架本来就不同（代码页有树、SVN 有工具栏、
 * 元数据/日志无左栏），切页时正文的 x / 宽度 / 高度全都会变。只盖面的话，侧栏宽度
 * 和工具栏高度这两个变化是露在遮罩外的，位移照样看得见 —— 所以热切换盖到
 * `.wb-content-frame`（工具栏 + 侧栏 + 正文整块），让重排发生在满遮盖下：
 * 起点是不透明底色、停两帧等布局落定，再淡出。
 *
 * 冷路由（面里还是骨架）不能照做：满遮盖会把骨架一起盖掉，加载期间整块工作区就是
 * 一片纯色，比骨架更差。这一路保持旧口径 —— 遮罩挂在面上、从半透明起，
 * 等骨架换成真实内容那一刻才淡出。
 */
const VEIL_COLD = 0.62;
/** 满遮盖停两帧：侧栏换列 + Monaco relayout 可能跨帧，停一帧不够。 */
const HOLD_MS = 32;

export function WorkspacePageMotion({ page, target }: { page: string; target: RefObject<HTMLDivElement> }) {
  const hidden = useAppHidden(), reduced = usePrefersReducedMotion();
  const previous = useRef(page);
  useLayoutEffect(() => {
    const changed = previous.current !== page;
    previous.current = page;
    const root = target.current;
    if (!changed || !root || hidden || reduced || document.hidden) return;

    let waiting: MutationObserver | undefined;
    let animation: Animation | undefined;
    let veil: HTMLDivElement | undefined;
    // 本次切换是否撞上了骨架。observer 二次触发时骨架已经没了，只能靠它记住来路。
    let cold = false;
    const dropVeil = () => {
      veil?.remove();
      veil = undefined;
    };
    // 遮罩一到位就撤：动画被取消、被打断、组件卸载都走这一条，不留在面上叠层。
    const stop = () => {
      animation?.cancel();
      animation = undefined;
      dropVeil();
    };
    const play = () => {
      const skeleton = root.querySelector(`[data-workspace-skeleton="${page}"][data-loading-region="document"]`);
      if (skeleton && !skeleton.closest("[hidden]")) {
        cold = true;
        return false;
      }
      // 只取当前可见的那一面：文件页是代码面，其余是文档面。
      const surface = root.querySelector<HTMLElement>("#wb-code-surface:not([hidden]), #wb-document-surface:not([hidden])");
      if (!surface) return false;
      // 热切换盖整块内容框；冷路由留在面上，别把骨架盖成纯色。
      const host = cold ? surface : (root.querySelector<HTMLElement>(".wb-content-frame") ?? surface);
      waiting?.disconnect();
      stop();
      veil = document.createElement("div");
      veil.className = "wb-page-veil";
      veil.setAttribute("aria-hidden", "true");
      host.append(veil);
      const full = host !== surface;
      animation = veil.animate?.(
        full ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: VEIL_COLD }, { opacity: 0 }],
        { duration: MOTION.page, easing: MOTION.ease, fill: "both", ...(full ? { delay: HOLD_MS } : {}) },
      );
      if (!animation) { dropVeil(); return true; }
      void animation.finished.then(dropVeil, dropVeil);
      return true;
    };
    // 冷路由：骨架换真实内容那一下才播（同一页面内后续的 DOM 变化不再触发，observer 已断开）。
    if (!play()) {
      waiting = new MutationObserver(play);
      waiting.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
    }
    return () => {
      waiting?.disconnect();
      stop();
    };
  }, [page, target, hidden, reduced]);
  return null;
}
