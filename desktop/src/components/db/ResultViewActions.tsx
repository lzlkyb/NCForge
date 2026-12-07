import { useState } from "react";
import { Icon } from "../ui/icon";
import { ContextMenu, type ContextMenuItem } from "../workspace/ContextMenu";

export function ResultViewActions({ items }: { items: ContextMenuItem[] }) {
  const [menu, setMenu] = useState<{ x: number; y: number; anchorTop: number } | null>(null);
  return <>
    <button type="button" className="dbx-btn ghost dbx-result-view-action" aria-label="结果视图设置" title="布局、放大、固定与释放结果" aria-haspopup="menu" aria-expanded={!!menu} onClick={event => {
      const box = event.currentTarget.getBoundingClientRect();
      setMenu(menu ? null : { x: box.left, y: box.bottom + 4, anchorTop: box.top - 4 });
    }}><Icon name="panel" size={16} /><Icon name="chevronDown" size={16} /></button>
    {menu && <ContextMenu {...menu} items={items} onClose={() => setMenu(null)} />}
  </>;
}
