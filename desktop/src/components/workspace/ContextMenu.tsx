import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useViewActive } from "../../lib/viewActivity";
import { Icon, type IconName } from "../ui/icon";

export interface ContextMenuItem {
  label: string;
  icon?: IconName;
  /** 右侧的快捷键提示。 */
  hint?: string;
  /** 危险操作（删除），红色文字。 */
  danger?: boolean;
  disabled?: boolean;
  /** 在这一项之前画一条分隔线。 */
  separator?: boolean;
  /**
   * 单选态：用于「当前是哪个档位」这类菜单（例如二进制列显示：自动 / 文本 / 原始 Hex）。
   * 之前调用方传了这个字段，类型里却没有，于是它一路被静默丢掉——菜单永远不打勾，
   * 用户看不出当前档位。现在补上类型与渲染。
   */
  checked?: boolean;
  onSelect: () => void;
}

/**
 * 在鼠标位置弹出的右键菜单。
 *
 * 与 `ui/Menu` 的区别：那个是「挂在某个按钮下面」的受控菜单，靠相对定位；
 * 右键菜单的锚点是鼠标坐标（可能落在任何地方），所以挂到 body 上用 fixed 定位，
 * 并按视口边界自动翻转，避免贴边时半个菜单在屏幕外。
 *
 * 关闭时机与系统菜单一致：点菜单外、Esc、滚动或改变窗口大小。
 */
export function ContextMenu({
  x,
  y,
  anchorTop = y,
  items,
  onClose,
  className,
}: {
  x: number;
  y: number;
  /** 菜单来自按钮时，上方要给按钮本身留出位置。 */
  anchorTop?: number;
  items: ContextMenuItem[];
  onClose: () => void;
  className?: string;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const viewActive = useViewActive();
  const returnFocus = useRef<HTMLElement | null>(null);
  const closeAndRestoreFocus = useCallback(() => {
    if (returnFocus.current?.isConnected) returnFocus.current.focus({ preventScroll: true });
    onClose();
  }, [onClose]);
  // 先按鼠标点渲染（不可见），量到真实尺寸后再纠正到不出界的位置，避免第一帧闪一下。
  const [pos, setPos] = useState<CSSProperties | null>(null);

  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const edge = 8, { offsetWidth: width, offsetHeight: height } = el;
    const above = anchorTop - edge, below = window.innerHeight - y - edge;
    const up = Math.max(height, el.scrollHeight) > below && above > below;
    const left = Math.max(edge, Math.min(x + width + edge > window.innerWidth ? x - width : x, window.innerWidth - width - edge));
    setPos({
      left,
      ...(up ? { bottom: window.innerHeight - anchorTop } : { top: y }),
      maxHeight: Math.max(0, up ? above : below),
    });
  }, [x, y, anchorTop, viewActive]);

  useEffect(() => {
    if (!viewActive) return;
    if (!returnFocus.current && document.activeElement instanceof HTMLElement) {
      returnFocus.current = document.activeElement;
    }
    // 打开就聚焦第一项：纯键盘用户（右键键 / Menu 键）不用再 Tab 一次，
    // 而且方向键的处理靠 activeElement 定位当前项。
    const first = boxRef.current?.querySelector<HTMLButtonElement>(
      '[role="menuitem"]:not(:disabled)',
    );
    first?.focus({ preventScroll: true });
  }, [viewActive]);

  useEffect(() => {
    if (!viewActive) { onClose(); return; }
    const onDown = (e: MouseEvent) => {      // 外部按下会由浏览器把焦点交给目标；关闭菜单不能再抢回触发器。
      if (!boxRef.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeAndRestoreFocus();
        return;
      }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
      const btns = Array.from(
        boxRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [],
      );
      if (!btns.length) return;
      e.preventDefault();
      const i = btns.indexOf(document.activeElement as HTMLButtonElement);
      const next =
        e.key === "Home"
          ? 0
          : e.key === "End"
            ? btns.length - 1
            : e.key === "ArrowDown"
              ? i < 0
                ? 0
                : (i + 1) % btns.length
              : i < 0
                ? btns.length - 1
                : (i <= 0 ? btns.length : i) - 1;
      btns[next].focus({ preventScroll: true });
      btns[next].scrollIntoView?.({ block: "nearest" });
    };
    const onLeave = (event: Event) => {
      if (!(event.target instanceof Node) || !boxRef.current?.contains(event.target)) closeAndRestoreFocus();
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    // 捕获阶段：文件树自己的滚动会让菜单飘在错误的位置，直接关掉
    window.addEventListener("scroll", onLeave, true);
    window.addEventListener("resize", onLeave);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", onLeave, true);
      window.removeEventListener("resize", onLeave);
    };
  }, [onClose, closeAndRestoreFocus, viewActive]);

  if (!viewActive) return null;

  // 菜单里有单选组时，未选中的项要占住图标位（否则组内文字左右错开）。
  const hasCheckable = items.some(item => item.checked !== undefined);

  return createPortal(
    <div
      ref={boxRef}
      role="menu"
      className={className ? `wb-ctx ${className}` : "wb-ctx"}
      style={{
        ...pos,
        visibility: pos ? undefined : "hidden",
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((item, i) => (
        <div key={item.label}>
          {item.separator && i > 0 && <div className="wb-ctx-sep" />}
          {/* label 被 ellipsis 截断时，title / aria-label 仍能给出完整动作名。 */}
          <button
            type="button"
            role="menuitem"
            className="wb-ctx-item"
            data-danger={item.danger || undefined}
            // 勾选态：`aria-current` 在任何 role 上都合法，不用为了打勾把 role 改掉
            // （键盘导航靠 `[role="menuitem"]` 定位，改 role 会一并失配）。
            aria-current={item.checked ? "true" : undefined}
            aria-label={item.label}
            title={item.hint ? `${item.label} · ${item.hint}` : item.label}
            disabled={item.disabled}
            onClick={() => {
              closeAndRestoreFocus();
              item.onSelect();
            }}
          >
            {item.checked
              ? <Icon name="check" size={16} className="wb-ctx-icon" />
              : item.icon
                ? <Icon name={item.icon} size={16} className="wb-ctx-icon" />
                : hasCheckable && <span className="wb-ctx-slot" aria-hidden="true" />}
            <span className="wb-ctx-label">{item.label}</span>
            {item.hint && <span className="wb-ctx-hint">{item.hint}</span>}
          </button>
        </div>
      ))}
    </div>,
    document.body,
  );
}
