import { useState } from "react";
import { Icon } from "../ui/icon";
import { toast } from "../ui/toast";
import { ContextMenu } from "../workspace/ContextMenu";
import { saveLayout, type GridLayout } from "../../lib/dbResultTools";

export function ResultDisplayOptions({ visible, total, templateLayoutKey, layout, onChange, onColumns, onFit }: {
  visible: number; total: number; templateLayoutKey?: string; layout: GridLayout;
  onChange: (layout: GridLayout) => void; onColumns: () => void; onFit: () => void;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number; anchorTop: number } | null>(null);
  return <>
    <button type="button" className="dbx-btn ghost" aria-label="显示选项" aria-haspopup="menu" aria-expanded={!!menu} onClick={event => {
      const box = event.currentTarget.getBoundingClientRect();
      setMenu(menu ? null : { x: box.left, y: box.bottom + 4, anchorTop: box.top - 4 });
    }}><Icon name="visibleColumns" size={16} /><span className="dbx-action-label">列</span><Icon name="chevronDown" size={16} /></button>
    {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} items={[
      { label: "结果列布局", icon: "visibleColumns", hint: `${visible} / ${total} 列`, onSelect: onColumns },
      ...(templateLayoutKey ? [{ label: "保存布局到查询模板", icon: "pin" as const, onSelect: () => {
        try { saveLayout(templateLayoutKey, layout); toast("列布局已保存到查询模板", "success"); }
        catch { toast("列布局未能保存，当前布局仍可使用", "error"); }
      } }] : []),
      { label: "长文本自动换行", icon: "wrapText", checked: layout.wrap, onSelect: () => onChange({ ...layout, wrap: !layout.wrap }) },
      { label: "自适应列宽", icon: "fitColumns", onSelect: onFit },
    ]} />}
  </>;
}
