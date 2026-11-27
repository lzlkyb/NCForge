import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { closeSurroundMenu, runSurround, useSurroundMenu, type SurroundAnchor } from "../../lib/surroundMenu";
import { matchSurround } from "../../lib/surround";
import { getKeymap } from "../../lib/keymap";

const WIDTH = 320;

/**
 * 「包围为」浮层：贴着当前行弹出，输入即过滤，回车执行。
 *
 * 为什么不用 Modal：这个动作是在写代码中间插一脚，视线不该离开光标所在行。
 * 用 Modal 居中会把用户从上下文里拽出来（重构菜单可以，因为它要读说明）。
 *
 * 打开时用完整列表测量并固定外框，筛选时输入框和光标行的相对位置才不会变。
 */
export function SurroundMenuHost() {
  const { open, anchor } = useSurroundMenu();
  return open && anchor ? <SurroundMenu anchor={anchor} /> : null;
}

function SurroundMenu({ anchor }: { anchor: SurroundAnchor }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [placed, setPlaced] = useState<{ left: number; top: number; height: number } | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const items = useMemo(() => matchSurround(query), [query]);

  useEffect(() => {
    // 等一帧再抢焦点：Monaco 在同一帧里还会 focus 一次编辑器
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  useLayoutEffect(() => {
    if (!boxRef.current) return;
    const naturalHeight = boxRef.current.offsetHeight;
    const below = anchor.bottom + 4;
    const above = anchor.top - 4;
    const roomBelow = window.innerHeight - 8 - below;
    const roomAbove = above - 8;
    const placeAbove = naturalHeight > roomBelow && roomAbove > roomBelow;
    const height = Math.max(0, Math.min(naturalHeight, placeAbove ? roomAbove : roomBelow));
    const left = Math.max(8, Math.min(anchor.left, window.innerWidth - boxRef.current.offsetWidth - 8));
    setPlaced({ left, top: placeAbove ? above - height : below, height });
  }, [anchor]);

  // 过滤后列表变短，选中项可能越界
  useEffect(() => {
    setActive((value) => Math.min(value, Math.max(0, items.length - 1)));
  }, [items.length]);

  useEffect(() => {
    const outside = (target: EventTarget | null) => !(target instanceof Node) || !boxRef.current?.contains(target);
    const onDown = (event: MouseEvent) => { if (outside(event.target)) closeSurroundMenu(); };
    // 滚动后锚点就失效了，继续开着只会飘到错误的位置
    const onWheel = (event: WheelEvent) => { if (outside(event.target)) closeSurroundMenu(); };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("wheel", onWheel, { passive: true });
    window.addEventListener("resize", closeSurroundMenu);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("resize", closeSurroundMenu);
    };
  }, []);

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      closeSurroundMenu();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!items.length) return;
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setActive((index) => (index + delta + items.length) % items.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const item = items[active];
      if (item) runSurround(item.id);
    }
  };

  return (
    <div
      ref={boxRef}
      role="dialog"
      aria-label="包围为"
      className="ui-surface fixed z-50 flex flex-col overflow-hidden rounded-lg border border-border bg-popover shadow-lg"
      style={{
        width: WIDTH,
        maxWidth: "calc(100vw - 16px)",
        height: placed?.height,
        left: placed?.left ?? anchor.left,
        top: placed?.top ?? anchor.bottom + 4,
        visibility: placed ? "visible" : "hidden",
      }}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <input
          ref={inputRef}
          role="combobox"
          aria-expanded
          aria-controls="surround-list"
          aria-autocomplete="list"
          aria-activedescendant={items[active] ? `surround-${items[active].id}` : undefined}
          value={query}
          onChange={(event) => { setQuery(event.target.value); setActive(0); }}
          onKeyDown={onKeyDown}
          placeholder="输入 if / try / for / while / 块"
          spellCheck={false}
          className="w-full bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
        />
        <span className="shrink-0 rounded border border-border px-1.5 text-[10px] text-muted-foreground">Esc</span>
      </div>

      <div id="surround-list" role="listbox" aria-label="包围方式" className="min-h-0 max-h-[240px] flex-1 overflow-auto p-1">
        {!items.length && (
          <p className="px-2 py-3 text-center text-xs text-muted-foreground">没有匹配的包围方式</p>
        )}
        {items.map((item, index) => (
          <button
            key={item.id}
            id={`surround-${item.id}`}
            type="button"
            role="option"
            aria-selected={index === active}
            onMouseEnter={() => setActive(index)}
            onClick={() => runSurround(item.id)}
            className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] transition-colors ${
              index === active ? "bg-accent text-accent-foreground" : "text-foreground hover:bg-accent"
            }`}
          >
            <span className="truncate">{item.label}</span>
            <span className="ml-auto shrink-0 font-mono text-[11px] text-muted-foreground">{item.tpl}</span>
          </button>
        ))}
      </div>

      <div className="flex shrink-0 items-center gap-3 border-t border-border bg-chrome px-3 py-1.5 text-[10px] text-muted-foreground">
        <span>↑↓ 选择</span>
        <span>Enter 确认</span>
        <span>Esc 取消</span>
        <span className="ml-auto">{getKeymap() === "idea" ? "Ctrl+Alt+T" : "Alt+Shift+Z"}</span>
      </div>
    </div>
  );
}
