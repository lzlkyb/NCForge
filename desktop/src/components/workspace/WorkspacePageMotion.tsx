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
 * 遮罩必须等「真实内容」到位再播：冷路由时面里还是骨架，这时淡入等于把骨架淡出来。
 */
const VEIL_START = 0.62;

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
      if (skeleton && !skeleton.closest("[hidden]")) return false;
      // 只取当前可见的那一面：文件页是代码面，其余是文档面。
      const surface = root.querySelector<HTMLElement>("#wb-code-surface:not([hidden]), #wb-document-surface:not([hidden])");
      if (!surface) return false;
      waiting?.disconnect();
      stop();
      veil = document.createElement("div");
      veil.className = "wb-page-veil";
      veil.setAttribute("aria-hidden", "true");
      surface.append(veil);
      animation = veil.animate?.([{ opacity: VEIL_START }, { opacity: 0 }], { duration: MOTION.page, easing: MOTION.ease, fill: "both" });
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
