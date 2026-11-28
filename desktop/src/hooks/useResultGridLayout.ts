import { useState } from "react";
import { toast } from "../components/ui/toast";
import type { Cell, ColumnMeta } from "../lib/dbApi";
import { loadLayout, saveLayout, type GridLayout } from "../lib/dbResultTools";
import { fitWidth } from "../lib/resultView";

export function useResultGridLayout(columns: ColumnMeta[], rows: Cell[][], keys: {
  layoutKey?: string;
  templateLayoutKey?: string;
  legacyLayoutKey?: string;
  initialLayout?: GridLayout;
  onLayoutChange?: (value: GridLayout) => void;
}) {
  const { layoutKey, templateLayoutKey, legacyLayoutKey, initialLayout, onLayoutChange } = keys;
  const [layout, setLayout] = useState(() => initialLayout ?? loadLayout(templateLayoutKey, layoutKey, loadLayout(legacyLayoutKey)));
  const setLayoutOnly = (value: GridLayout) => {
    setLayout(value);
    onLayoutChange?.(value);
    try { saveLayout(layoutKey, value); }
    catch { toast("列布局未能保存，当前布局仍可使用", "error"); }
  };
  // Clear only widths so column order, visibility, and decoding stay as configured.
  const fitAll = () => setLayoutOnly({ ...layout, widths: {} });
  const fitOne = (index: number) => {
    const column = columns[index];
    if (column) setLayoutOnly({ ...layout, widths: { ...layout.widths, [column.name]: fitWidth(column, rows, index) } });
  };
  return { layout, setLayoutOnly, fitAll, fitOne };
}
