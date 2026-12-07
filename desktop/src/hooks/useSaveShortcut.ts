import { useCallback, useEffect, useRef } from "react";
import { flushSync } from "react-dom";

/** Ctrl+S reviews only the focused result. Flush the current input before reading the latest plan. */
export function useSaveShortcut(review: () => void, enabled: boolean, owner: string, dirty = enabled) {
  const latest = useRef({ review, enabled, dirty });
  latest.current = { review, enabled, dirty };
  const openReview = useCallback((root?: Element) => {
    if (!latest.current.enabled) return false;
    const result = root ?? [...document.querySelectorAll(".dbx-result-table")]
      .find(el => el.getAttribute("data-result-edit-owner") === owner && !el.closest("[hidden]"));
    const flush = new Event("ncforge-grid-flush", { cancelable: true });
    if (result) flushSync(() => result.querySelector(".dbx-grid")?.dispatchEvent(flush));
    if (flush.defaultPrevented) return false;
    if (!latest.current.dirty) return false;
    latest.current.review();
    return true;
  }, [owner]);
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.isComposing || event.keyCode === 229 || event.key.toLowerCase() !== "s") return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const root = target?.closest(".dbx-result-table");
      if (!root || target?.closest("[hidden]") || root.getAttribute("data-result-edit-owner") !== owner) return;
      if (!openReview(root)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [enabled, owner, openReview]);
  return () => { openReview(); };
}
