import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

const STORAGE_KEY = "ncforge-db-result-height";
const MIN_RESULT = 90;
const MIN_EDITOR = 140;
export type SqlConsoleFocus = "split" | "editor" | "results";
interface ConsoleLayout { preferred: number; focus: SqlConsoleFocus }
function savedHeight(): number {
  try {
    const value = Number(localStorage.getItem(STORAGE_KEY));
    return Number.isFinite(value) && value >= MIN_RESULT ? value : 300;
  } catch { return 300; }
}

/** 保存用户偏好，实际高度随可用空间限制；缩小窗口不能覆盖正常窗口的偏好。 */
export function useSqlConsoleSplit(tabId: string) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const splitterRef = useRef<HTMLDivElement>(null);
  const dragCleanup = useRef<(() => void) | null>(null);
  const [dragging, setDragging] = useState(false);
  const [initialHeight] = useState(savedHeight);
  const [layouts, setLayouts] = useState<Record<string, ConsoleLayout>>({});
  const preferred = layouts[tabId]?.preferred ?? initialHeight;
  const focus = layouts[tabId]?.focus ?? "split";
  const preferredRef = useRef(new Map<string, number>());
  const [{ bodyHeight, splitterHeight }, setGeometry] = useState({ bodyHeight: 0, splitterHeight: 0 });
  const availableResults = (body: number, splitter: number) => Math.max(MIN_RESULT, body - MIN_EDITOR - splitter);
  const max = bodyHeight > 0 ? availableResults(bodyHeight, splitterHeight) : preferred;
  const height = Math.min(preferred, max);

  // 首次绘制前限制保存的高度，避免在低窗口先用原始偏好挤压编辑器。
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const splitter = splitterRef.current;
    const measure = () => {
      const bodyHeight = body.clientHeight;
      const measuredHeight = splitter?.offsetHeight ?? 0;
      if (bodyHeight <= 0) return;
      setGeometry(previous => {
        // Density can resize the handle independently of the console. Keep the
        // last nonzero measurement while focus mode or an inactive tab hides it.
        const splitterHeight = measuredHeight || previous.splitterHeight;
        return bodyHeight === previous.bodyHeight && splitterHeight === previous.splitterHeight
          ? previous : { bodyHeight, splitterHeight };
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    if (splitter) observer.observe(splitter);
    measure();
    return () => { observer.disconnect(); dragCleanup.current?.(); };
  }, []);
  useLayoutEffect(() => () => { dragCleanup.current?.(); }, [tabId]);

  const currentMax = () => availableResults(bodyRef.current?.clientHeight || bodyHeight, splitterRef.current?.offsetHeight || splitterHeight);
  const change = (value: number) => {
    const next = Math.max(MIN_RESULT, Math.min(currentMax(), value));
    preferredRef.current.set(tabId, next);
    setLayouts(current => current[tabId]?.preferred === next
      ? current : { ...current, [tabId]: { preferred: next, focus: current[tabId]?.focus ?? "split" } });
  };
  const save = () => { try { localStorage.setItem(STORAGE_KEY, String(preferredRef.current.get(tabId) ?? preferred)); } catch { /* 当前高度仍有效。 */ } };
  const setFocus = useCallback((next: SqlConsoleFocus) => {
    dragCleanup.current?.();
    // 专注模式属于当前文档，不能把隐藏后的全高写回用户的分隔比例。
    setLayouts(current => ({ ...current, [tabId]: { preferred: current[tabId]?.preferred ?? initialHeight, focus: next } }));
  }, [initialHeight, tabId]);
  const startDrag = (startY: number, pointerId?: number) => {
    if (focus !== "split") return;
    dragCleanup.current?.();
    const start = height;
    let frame: number | null = null, pendingHeight = start;
    const apply = () => { frame = null; change(pendingHeight); };
    const finish = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", pointerEnd);
      window.removeEventListener("pointercancel", pointerEnd);
      window.removeEventListener("lostpointercapture", pointerEnd);
      window.removeEventListener("blur", finish);
      if (frame !== null) { cancelAnimationFrame(frame); apply(); }
      dragCleanup.current = null;
      setDragging(false);
      save();
    };
    const move = (event: PointerEvent) => {
      if (pointerId !== undefined && event.pointerId !== pointerId) return;
      if (!(event.buttons & 1)) return finish();
      // Keep the latest pointer coordinate and relayout Monaco and the grid once per frame.
      pendingHeight = start + startY - event.clientY;
      if (frame === null) frame = requestAnimationFrame(apply);
    };
    const pointerEnd = (event: PointerEvent) => { if (pointerId === undefined || event.pointerId === pointerId) finish(); };
    dragCleanup.current = finish;
    setDragging(true);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", pointerEnd);
    window.addEventListener("pointercancel", pointerEnd);
    window.addEventListener("lostpointercapture", pointerEnd);
    window.addEventListener("blur", finish);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (focus !== "split") return;
    const step = event.shiftKey ? 48 : 16;
    if (event.key === "ArrowUp") change(height + step);
    else if (event.key === "ArrowDown") change(height - step);
    else if (event.key === "Home") change(MIN_RESULT);
    else if (event.key === "End") change(currentMax());
    else return;
    event.preventDefault(); save();
  };
  return { bodyRef, splitterRef, height, resultHeight: focus === "results" ? bodyHeight || height : height, focus, setFocus, min: MIN_RESULT, max, startDrag, onKeyDown, dragging };
}
