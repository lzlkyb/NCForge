import { useRef, type PointerEvent as ReactPointerEvent } from "react";

export type Side = "local" | "remote";

/** 指针下面是哪个拖放目标（两栏的外框和上方的按日期上传条都带 `data-pane`）。 */
export function paneAt(x: number, y: number): string | null {
  return document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-pane]")?.dataset.pane ?? null;
}

/**
 * 两栏之间拖拽：左拖到右 = 上传，右拖到左 = 下载。
 * 不用 HTML5 拖放：窗口开着 Tauri 的文件拖放（接收资源管理器拖进来的文件），Windows 的 WebView2
 * 在这种情况下收不到页面内的 drop 事件。改用指针事件：按下后移动超过 5px 算拖拽，松开时看指针下面是哪一栏。
 */
export function usePaneDrag(onHover: (side: Side | null) => void, onDrop: (from: Side) => void) {
  const moved = useRef(false);
  const begin = (e: ReactPointerEvent, from: Side, count: number) => {
    if (e.button !== 0 || count === 0) return;
    const start = { x: e.clientX, y: e.clientY };
    moved.current = false;
    let ghost: HTMLDivElement | null = null;
    const target = (x: number, y: number) => {
      const side = paneAt(x, y);
      return (side === "local" || side === "remote") && side !== from ? side : null;
    };
    const move = (ev: PointerEvent) => {
      if (!ghost && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 5) return;
      if (!ghost) {
        moved.current = true;
        ghost = document.createElement("div");
        ghost.className = "pointer-events-none fixed z-[60] rounded-md bg-primary px-2 py-1 text-xs text-primary-foreground shadow";
        ghost.textContent = `${from === "local" ? "上传" : "下载"} ${count} 项`;
        document.body.append(ghost);
      }
      ghost.style.left = `${ev.clientX + 12}px`;
      ghost.style.top = `${ev.clientY + 12}px`;
      onHover(target(ev.clientX, ev.clientY));
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", key, true);
      ghost?.remove();
      onHover(null);
    };
    const up = (ev: PointerEvent) => {
      end();
      if (moved.current && target(ev.clientX, ev.clientY)) onDrop(from);
    };
    const key = (ev: KeyboardEvent) => { if (ev.key === "Escape") { ev.stopPropagation(); end(); } };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", key, true);
  };
  /** 刚才那次按下是不是拖拽：拖拽松开时不能再当成点击去改选中项。 */
  return { begin, wasDrag: () => moved.current };
}
