import { createContext, useContext, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { isImeComposing } from "../../lib/utils";

const Selection = createContext<{ selected: string; select: (key: string) => void } | null>(null);

/** A tree has one selected object; opening is an explicit double-click or Enter action. */
export function DbTreeSelection({ children }: { children: ReactNode }) {
  const [selected, select] = useState("");
  return <Selection.Provider value={{ selected, select }}>{children}</Selection.Provider>;
}

export function DbTreeButton({ itemKey, onOpen, onClick, onKeyDown, onContextMenu, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { itemKey: string; onOpen?: () => void }) {
  const selection = useContext(Selection);
  return <button {...props} type="button" data-active={selection?.selected ? selection.selected === itemKey || undefined : props["data-active" as keyof typeof props]}
    onClick={event => { selection?.select(itemKey); onClick?.(event); }}
    onDoubleClick={() => { selection?.select(itemKey); onOpen?.(); }}
    onContextMenu={event => { selection?.select(itemKey); onContextMenu?.(event); }}
    onKeyDown={event => {
      if (isImeComposing(event.nativeEvent)) return;
      onKeyDown?.(event);
      if (!event.defaultPrevented && event.key === "Enter") { event.preventDefault(); selection?.select(itemKey); onOpen?.(); }
    }} />;
}
