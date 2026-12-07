import type { ContextMenuItem } from "../components/workspace/ContextMenu";
import { toast } from "../components/ui/toast";
import type { Cell } from "./dbApi";
import { quickCopyTransfer } from "./resultTransferQuick";
import { scopeIndices, type TransferFrame } from "./resultTransferContext";

/** Metadata copying shares one dismissible receipt and preserves identifier case. */
export async function copyDbText(text: string): Promise<void> {
  try { await navigator.clipboard.writeText(text); toast("已复制", "success", { key: "db-copy" }); }
  catch { toast("剪贴板写入失败，请检查权限或使用 Ctrl+C", "error", { key: "db-copy" }); }
}

export function columnMetadataItems(name: string, description?: string): ContextMenuItem[] {
  return [
    { label: "复制列名", icon: "copy", hint: name, onSelect: () => void copyDbText(name) },
    { label: description ? "复制中文说明" : "复制中文说明（此列无说明）", disabled: !description,
      onSelect: () => { if (description) void copyDbText(description); } },
  ];
}

/** Keep uniqueness inside selected rows; clearing selection first would widen it. */
export function copyUniqueValues(frame: TransferFrame, col: number, valueAt: (r: number, c: number) => Cell, edits?: ReadonlyMap<string, Cell>) {
  const seen = new Set<Cell>();
  const order = scopeIndices(frame, frame.selection ? "selection" : "filtered").filter(r => {
    const value = valueAt(r, col); if (seen.has(value)) return false; seen.add(value); return true;
  });
  return quickCopyTransfer({ ...frame, order, visible: [col], selection: null }, "tsv", false, edits);
}
