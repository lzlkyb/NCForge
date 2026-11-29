import { useState } from "react";
import type { ColumnMeta } from "../../lib/dbApi";
import { defaultLayout, type GridLayout } from "../../lib/dbResultTools";
import { Icon } from "../ui/icon";
import { Modal } from "../ui/Modal";

export function GridColumns({ columns, zh, layout, onChange, onClose }: {
  columns: ColumnMeta[];
  zh?: Record<string, string>;
  layout: GridLayout;
  onChange: (value: GridLayout) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const names = [...new Set([...layout.order, ...columns.map(column => column.name)])]
    .filter(name => columns.some(column => column.name === name));
  const visibleCount = names.filter(name => !layout.hidden.includes(name)).length;
  const needle = query.trim().toLowerCase();
  const matching = names.filter(name => name.toLowerCase().includes(needle) || zh?.[name.toLowerCase()]?.toLowerCase().includes(needle));
  const move = (index: number, offset: number) => {
    const next = [...names];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    onChange({ ...layout, order: next });
  };
  return (
    <Modal open ariaLabel="结果列布局" className="modal-surface dbx-column-dialog" onClose={onClose}>
      <h2>结果列布局</h2>
      <p>固定列显示在最左侧，至少保留一列。布局按连接与对象保存。</p>
      <input type="search" className="dbx-inp" aria-label="查找结果列" placeholder="字段名或中文说明"
        value={query} onChange={event => setQuery(event.target.value)} />
      <div className="dbx-column-list">
        {matching.map(name => {
          const index = names.indexOf(name);
          const key = name.toLowerCase();
          const description = zh?.[key];
          const shown = !layout.hidden.includes(name);
          return <div key={name}>
            <label title={description ? `${name} · ${description}` : name}>
              <input type="checkbox" checked={shown} disabled={shown && visibleCount === 1}
                onChange={event => onChange({ ...layout, hidden: event.target.checked ? layout.hidden.filter(column => column !== name) : [...layout.hidden, name] })} />
              <span className="dbx-column-name">{key}{description && <small>{description}</small>}</span>
            </label>
            <label><input type="checkbox" checked={layout.frozen.includes(name)} aria-label={`固定 ${name}`}
              onChange={event => onChange({ ...layout, frozen: event.target.checked ? [...layout.frozen, name] : layout.frozen.filter(column => column !== name) })} />固定</label>
            <button type="button" className="dbx-btn" aria-label={`上移 ${name}`} disabled={index === 0} onClick={() => move(index, -1)}><Icon name="chevronDown" className="dbx-chevron-up" size={16} /></button>
            <button type="button" className="dbx-btn" aria-label={`下移 ${name}`} disabled={index === names.length - 1} onClick={() => move(index, 1)}><Icon name="chevronDown" size={16} /></button>
          </div>;
        })}
        {!matching.length && <p role="status">没有匹配的字段</p>}
      </div>
      <div className="dbx-filter-actions">
        <button type="button" className="dbx-btn" aria-pressed={layout.wrap} onClick={() => onChange({ ...layout, wrap: !layout.wrap })}>长文本换行</button>
        <button type="button" className="dbx-btn" onClick={() => onChange({ ...layout, widths: {} })}>自动适应列宽</button>
        <button type="button" className="dbx-btn" onClick={() => onChange(defaultLayout())}>恢复默认布局</button>
        <button type="button" className="dbx-btn pri" onClick={onClose}>完成</button>
      </div>
    </Modal>
  );
}
