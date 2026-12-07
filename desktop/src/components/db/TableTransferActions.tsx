import { useState } from "react";
import { Icon } from "../ui/icon";
import { ContextMenu } from "../workspace/ContextMenu";

export type TableTransfer = { onImport?: () => void; importBlocked?: string; onExport?: () => void; exportBlocked?: string };

/** 结果输出与独立整表查询共用入口，但在执行前明确区分数据范围。 */
export function TableTransferActions({ onResultExport, onImport, importBlocked, onExport, exportBlocked }: TableTransfer & { onResultExport?: () => void }) {
  const [menu, setMenu] = useState<{ x: number; y: number; anchorTop: number } | null>(null);
  return <>
    <button type="button" className="dbx-btn ghost" aria-label="导出数据" title={exportBlocked || "选择当前结果或独立查询整表导出"} aria-haspopup="menu" aria-expanded={!!menu} onClick={event => {
      const box = event.currentTarget.getBoundingClientRect();
      setMenu(menu ? null : { x: box.left, y: box.bottom + 4, anchorTop: box.top - 4 });
    }}><Icon name="download" size={16} /><span>导出…</span><Icon name="chevronDown" size={16} /></button>
    {onImport && <button type="button" className="dbx-btn ghost" aria-label="导入到此表" disabled={!!importBlocked}
      title={importBlocked || "从 CSV / JSON / XLSX 文件导入到当前表"} onClick={onImport}><Icon name="upload" size={16} /><span>导入…</span></button>}
    {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} items={[
      { label: "当前结果…", icon: "download", hint: onResultExport ? "已加载数据" : "请先查询", disabled: !onResultExport, onSelect: () => onResultExport?.() },
      { label: "整表 INSERT…", icon: "database", hint: exportBlocked ? "当前不可用" : "独立查询", separator: true,
        disabled: !onExport || !!exportBlocked, onSelect: () => onExport?.() },
    ]} />}
  </>;
}
