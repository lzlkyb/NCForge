import { useState } from "react";
import { Icon } from "../ui/icon";
import { Dialog, DialogHeader, DialogTitle } from "../ui/dialog";
import { ContextMenu } from "../workspace/ContextMenu";
import { DbTreeButton } from "./DbTreeButton";
import type { ColumnInfo } from "../../lib/dbApi";
import { columnMetadataItems, copyDbText } from "../../lib/resultMenuActions";
import { qualifiedDbName } from "../../lib/dbObjectNames";

/** Field actions live on the field and never assume a target SQL editor. */
export function ConnColumnRow({ column: c, table, connId, schema }: { column: ColumnInfo; table: string; connId: string; schema?: string }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [info, setInfo] = useState(false);
  const items = [
    ...columnMetadataItems(c.name, c.zh || c.comment || undefined),
    { label: "复制限定字段名", onSelect: () => void copyDbText(qualifiedDbName(...(schema ? [schema] : []), table, c.name)) },
    { label: "查看列信息", onSelect: () => setInfo(true) },
  ];
  return <>
    <DbTreeButton itemKey={`column:${connId}:${schema}:${table}:${c.name}`} className="dbx-trow" style={{ paddingLeft: 28 }}
      title={c.comment ?? c.zh ?? ""} onOpen={() => setInfo(true)} onContextMenu={event => { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY }); }}
      onKeyDown={event => { if (event.key === "ContextMenu" || event.key === "F10" && event.shiftKey) { event.preventDefault(); const rect = event.currentTarget.getBoundingClientRect(); setMenu({ x: rect.left, y: rect.bottom }); } }}>
      {c.pk ? <Icon name="key" className="dbx-tree-primary-key" size={16} /> : <span style={{ width: 16 }} />}
      <span className="nm">{c.name.toLowerCase()}</span>{c.zh && <span className="zh">{c.zh}</span>}<span className="ty">{c.full}</span>
    </DbTreeButton>
    {menu && <ContextMenu {...menu} items={items} onClose={() => setMenu(null)} />}
    {info && <Dialog open ariaLabel="列信息" onClose={() => setInfo(false)}>
      <DialogHeader><DialogTitle>{c.name}</DialogTitle></DialogHeader>
      <dl><dt>表</dt><dd>{table}</dd><dt>类型</dt><dd>{c.full}</dd><dt>说明</dt><dd>{c.zh || c.comment || "无"}</dd>
        <dt>允许 NULL</dt><dd>{c.nullable ? "是" : "否"}</dd><dt>主键</dt><dd>{c.pk ? "是" : "否"}</dd><dt>默认值</dt><dd>{c.default ?? "无"}</dd></dl>
      <div className="dbx-filter-actions"><button type="button" className="dbx-btn" onClick={() => setInfo(false)}>关闭</button></div>
    </Dialog>}
  </>;
}
