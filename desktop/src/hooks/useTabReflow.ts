import { useLayoutEffect, useRef, type RefObject } from "react";
import { useAppHidden } from "../lib/appVisibility";
import { usePrefersReducedMotion } from "./usePrefersReducedMotion";
import { MOTION } from "../lib/motion";

/** Only closing tabs repositions retained labels. Pixel scrolling and typing never enter this path. */
export function useTabReflow(container: RefObject<HTMLElement>, signature: string) {
  const previous = useRef(new Map<string, { left: number; node: HTMLElement }>());
  const animations = useRef(new Map<HTMLElement, Animation>());
  const hidden = useAppHidden(), reduced = usePrefersReducedMotion();
  useLayoutEffect(() => {
    const host = container.current; if (!host) return;
    const cancelAnimations = (notify = true) => {
      const running = animations.current.size;
      animations.current.forEach(animation => animation.cancel());
      animations.current.clear();
      delete host.dataset.tabReflow;
      if (running && notify) host.dispatchEvent(new Event("motion-layout-settled"));
      return running;
    };
    if (hidden || reduced) {
      cancelAnimations();
      previous.current.clear();
      return;
    }
    const nodes = [...host.querySelectorAll<HTMLElement>('[role="tab"][data-path]')];
    const closing = previous.current.size > nodes.length;
    const measure = () => {
      const bounds = closing ? host.getBoundingClientRect() : null;
      // Collect all geometry before cancelling/starting animations: interleaved writes
      // would force layout again for each following tab.
      const positions = nodes.map(node => ({
        node, box: node.getBoundingClientRect(),
        transform: animations.current.has(node) && typeof DOMMatrixReadOnly !== "undefined"
          ? new DOMMatrixReadOnly(getComputedStyle(node).transform).m41 : 0,
      }));
      const oldPositions = previous.current;
      const next = new Map<string, { left: number; node: HTMLElement }>();
      const wasRunning = cancelAnimations(false);
      for (const { node, box, transform } of positions) {
        const old = oldPositions.get(node.dataset.path!);
        const left = box.left - transform;
        next.set(node.dataset.path!, { left, node });
        if (!bounds || !old || !node.animate || box.right < bounds.left || box.left > bounds.right) continue;
        const delta = old.left + transform - left;
        if (Math.abs(delta) < .5 || Math.abs(delta) > bounds.width) continue;
        const animation = node.animate([{ transform: `translateX(${delta}px)` }, { transform: "none" }], { duration: MOTION.feedback, easing: MOTION.ease });
        animations.current.set(node, animation);
        host.dataset.tabReflow = "true";
        void animation.finished.catch(() => {}).then(() => {
          if (animations.current.get(node) !== animation) return;
          animations.current.delete(node);
          if (!animations.current.size) { delete host.dataset.tabReflow; host.dispatchEvent(new Event("motion-layout-settled")); }
        });
      }
      previous.current = next;
      if (wasRunning && !animations.current.size) host.dispatchEvent(new Event("motion-layout-settled"));
    };
    if (closing) { measure(); return; }
    // Returning from another page invalidates the retained surface's layout. Allow
    // one rendering opportunity before reading its baseline; never animate a return.
    previous.current.clear();
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(measure); });
    return () => cancelAnimationFrame(frame);
  }, [container, signature, hidden, reduced]);
  useLayoutEffect(() => {
    const running = animations.current;
    return () => { running.forEach(animation => animation.cancel()); running.clear(); };
  }, []);
}
