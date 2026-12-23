import { useMemo, useRef, useState } from "react";
import { dbTaskSpec } from "../../lib/dbOperations";
import { DB_TABLE } from "../../lib/iconTone";
import { mdDictReveal, mdErrorText, stampText, type ExportOut } from "../../lib/mdDict";
import { exportLookup, type LookupExportFormat, type MdLookupReference, type MdLookupTable } from "../../lib/mdDictBrowse";
import { beginOperation } from "../../lib/operations";
import { formatBytes } from "../../lib/utils";
import { Icon } from "../ui/icon";
import { toast } from "../ui/toast";

const FIELDS = ["字段名", "数据库类型", "中文名", "引用对象"];

interface BrowseDetailsProps {
  table: MdLookupTable;
  tabId: string;
  connId: string | null;
  source: string;
  offline: boolean;
  archive: MdLookupTable[];
  onSelect: (name: string) => void;
}

export function MdDictBrowseDetails({ table, tabId, connId, source, offline, archive, onSelect }: BrowseDetailsProps) {
  const [relations, setRelations] = useState(false);
  const [onlyRefs, setOnlyRefs] = useState(false);
  const [saving, setSaving] = useState<LookupExportFormat | null>(null);
  const [saved, setSaved] = useState<ExportOut | null>(null);
  const exportLock = useRef(false);
  const refsByField = useMemo(() => {
    const grouped = new Map<string, MdLookupReference[]>();
    for (const ref of table.references) {
      if (ref.sourceTable === table.name) {
        const refs = grouped.get(ref.sourceColumn) ?? [];
        refs.push(ref);
        grouped.set(ref.sourceColumn, refs);
      }
    }
    return grouped;
  }, [table.name, table.references]);
  const fields = onlyRefs ? table.fields.filter((field) => refsByField.has(field.name)) : table.fields;
  const canNavigate = (name: string) => !offline || archive.some((item) => item.name === name);

  const save = async (format: LookupExportFormat) => {
    if (exportLock.current) return;
    const task = beginOperation(dbTaskSpec(
      "dict.lookup.export:" + tabId, "导出 NC 数据字典", connId, "NC 字典", source, tabId,
    ));
    if (!task) return;
    exportLock.current = true;
    setSaving(format);
    try {
      const tables = format === "csv" ? [{ ...table, fields }] : archive;
      const output = await exportLookup({ tables, source, generated: stampText() }, format);
      setSaved(output);
      task.finish("success", "已保存 " + output.name);
      toast("已导出 " + output.name, "success");
    } catch (error) {
      const text = mdErrorText(error);
      task.finish("failed", text);
      toast(text, "error");
    } finally {
      exportLock.current = false;
      setSaving(null);
    }
  };

  return (
    <div className="md-res md-browse-detail">
      <div className="md-browse-title">
        <Icon name={DB_TABLE.icon} size={16} tone={DB_TABLE.tone} />
        {table.displayName && <strong>{table.displayName}</strong>}
        <code>{table.name}</code>
        <span className="md-hint">{[offline ? "离线快照" : "", source, table.schema].filter(Boolean).join(" · ")}</span>
      </div>
      <div className="md-browse-model">
        <span>元数据 <code>{[table.resid, table.metadataId].filter(Boolean).join(" · ") || "—"}</code></span>
        <span>类名 {table.classes.length === 0 ? <code>—</code> : table.classes.map((entry) => (
          <code key={JSON.stringify([entry.id, entry.fullName, entry.name])} title={entry.id}>
            {entry.fullName || entry.name || entry.id}
          </code>
        ))}</span>
      </div>
      <div className="md-browse-tools">
        <div className="ux-segment" role="group" aria-label="对象详情">
          <button type="button" aria-pressed={!relations} onClick={() => setRelations(false)}>字段</button>
          <button type="button" aria-pressed={relations} onClick={() => setRelations(true)}>引用关系</button>
        </div>
        {!relations && (
          <label className="dbx-chk">
            <input type="checkbox" checked={onlyRefs} onChange={(event) => setOnlyRefs(event.currentTarget.checked)} />
            只看引用字段
          </label>
        )}
        <span className="dbx-sp" />
        <button className="dbx-btn" type="button" disabled={saving !== null || fields.length === 0}
          onClick={() => void save("csv")}>{saving === "csv" ? "正在导出…" : "导出 CSV"}</button>
        <button className="dbx-btn" type="button" disabled={saving !== null || archive.length === 0}
          title={"导出已打开的 " + archive.length + " 张表"}
          onClick={() => void save("html")}>
          <Icon name="download" size={16} />{saving === "html" ? "正在导出…" : "导出离线字典"}
        </button>
      </div>
      {saved && (
        <div className="md-note" data-tone="info" role="status">
          <span title={saved.path}>{saved.name} · {formatBytes(saved.bytes)}</span>
          <button className="md-link" type="button"
            onClick={() => void mdDictReveal(saved.path).catch((error) => toast(mdErrorText(error), "error"))}>
            打开所在文件夹
          </button>
        </div>
      )}
      {table.notes.map((note) => <div className="md-note" data-tone="warn" key={note}>{note}</div>)}
      {relations ? (
        <div className="md-browse-links">
          {table.references.map((ref) => {
            const other = ref.sourceTable === table.name ? ref.targetTable : ref.sourceTable;
            return (
              <div key={referenceKey(ref)}>
                <code>{ref.sourceTable}.{ref.sourceColumn}</code><Icon name="arrowRight" size={16} />
                <code>{ref.targetTable}.{ref.targetColumn}</code>
                <span className="md-hint">{ref.kind === "foreignKey" ? "数据库外键" : "NC 类引用"}</span>
                {canNavigate(other) && other !== table.name && (
                  <button className="dbx-btn ghost" type="button" onClick={() => onSelect(other)}>查看 {other}</button>
                )}
              </div>
            );
          })}
          {table.references.length === 0 && <p className="md-browse-hint">当前对象没有可确认的引用关系。</p>}
        </div>
      ) : (
        <div className="md-browse-table">
          <table aria-label="字典字段">
            <thead><tr>{FIELDS.map((field) => <th scope="col" key={field}>{field}</th>)}</tr></thead>
            <tbody>
              {fields.map((field) => {
                const refs = refsByField.get(field.name);
                return (
                  <tr key={field.name}>
                    <td><code>{field.name}</code></td><td><code>{field.type}</code></td>
                    <td>{field.displayName || "—"}</td>
                    <td>{refs?.map((ref) => canNavigate(ref.targetTable) && ref.targetTable !== table.name ? (
                      <button className="dbx-btn ghost" type="button" key={referenceKey(ref)}
                        title={ref.targetTable + "." + ref.targetColumn} onClick={() => onSelect(ref.targetTable)}>
                        {ref.targetTable}
                      </button>
                    ) : <code key={referenceKey(ref)}>{ref.targetTable}.{ref.targetColumn}</code>) ?? "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {fields.length === 0 && <p className="md-browse-hint">{onlyRefs ? "当前对象没有引用字段。" : "当前对象没有可读取的字段。"}</p>}
        </div>
      )}
    </div>
  );
}

function referenceKey(ref: MdLookupReference) {
  return JSON.stringify([ref.sourceTable, ref.sourceColumn, ref.targetTable, ref.targetColumn]);
}
