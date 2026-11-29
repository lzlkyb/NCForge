import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { BmfEntry } from "../../lib/bmf";
import type { LinkedProject } from "../../lib/linkedProjects";
import type { ProjectBadge } from "../../lib/linkedProjects";
import { metaProjectGroups } from "../../lib/metaProjectGroups";
import { normalizeBmfPath } from "../../lib/bmfPath";
import { Icon } from "../ui/icon";
import { useScrollFrame } from "../../hooks/useScrollFrame";
import { retainViewport, visibleRange } from "../../lib/scrollViewport";

type Row = { kind: "group"; key: string; name: string; path: string | null; badge: ProjectBadge | null; count: number; top: number; height: number } | { kind: "entry"; entry: BmfEntry; top: number; height: number };

/** 来源树用可见区渲染；折叠隐藏成员而不销毁当前文档的选中状态。 */
export function MetaResourceList({ entries, projects, root, selected, search, locked, onSelect }: {
  entries: BmfEntry[];
  /** 工作区工程清单（树顶行同一份）：分组键是「所属工程」而不是 `.classpath` 闭包。 */
  projects: LinkedProject[];
  /** 工作区根：只作未知归属的兜底组（清单还没读出来时条目有地方放），不带身份徽标。 */
  root: string | null;
  selected: string | null; search: string; locked: boolean; onSelect: (entry: BmfEntry) => void;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [viewport, setViewport] = useState({ top: 0, height: 500 });
  const ref = useRef<HTMLDivElement>(null);
  const scrollFrame = useScrollFrame(() => {
    const node = ref.current;
    if (node) setViewport(previous => retainViewport(previous, { top: node.scrollTop, height: node.clientHeight || 500 }, 264));
  });
  const rows = useMemo(() => {
    const query = search.trim().toLowerCase();
    const kept = query
      ? entries.filter((e) => [e.name, e.displayName, e.module].some((v) => v.toLowerCase().includes(query)))
      : entries;
    const result: Row[] = [];
    let top = 0;
    for (const group of metaProjectGroups(kept, projects, root)) {
      // 搜索时收起空组：查询已经把条目滤过一遍，一排「0」摆着只是噪音
      if (query && !group.entries.length) continue;
      result.push({ kind: "group", key: group.key, name: group.name, path: group.path, badge: group.badge, count: group.entries.length, top, height: 28 });
      top += 28;
      if (!query && collapsed.has(group.key)) continue;
      for (const entry of group.entries) {
        result.push({ kind: "entry", entry, top, height: 44 });
        top += 44;
      }
    }
    return result;
  }, [entries, projects, root, search, collapsed]);
  const total = rows.length ? rows[rows.length - 1].top + rows[rows.length - 1].height : 0;
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    node.scrollTop = Math.min(node.scrollTop, Math.max(0, total - node.clientHeight));
    const measure = scrollFrame.schedule;
    scrollFrame.flush();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [total, scrollFrame]);
  useLayoutEffect(() => {
    const row = rows.find((r) => r.kind === "entry" && selected && normalizeBmfPath(r.entry.path) === normalizeBmfPath(selected));
    const node = ref.current;
    if (!node || !row) return;
    if (row.top < node.scrollTop || row.top + row.height > node.scrollTop + (node.clientHeight || 500)) {
      node.scrollTop = Math.max(0, row.top - 40);
      setViewport((v) => ({ ...v, top: node.scrollTop }));
    }
  }, [selected, rows]);
  const range = visibleRange(rows, viewport.top, viewport.height, 264);
  const visible = rows.slice(range.first, range.last);
  return <div className="meta-tree" ref={ref} onScroll={scrollFrame.schedule}>
    {!rows.length && <p className="meta-tree-empty">{entries.length ? "没有匹配的组件" : "工作区的显示工程里没有找到 .bmf 文件"}</p>}
    <div className="meta-resource-rows" style={{ height: total }}>
      {visible.map((row) => row.kind === "group" ? <button type="button" key={row.key} className="meta-group-head" style={{ top: row.top, height: row.height }} title={row.path ? `${row.path}\n${row.name} 工程下的 BMF 组件` : row.name}
        aria-expanded={!!search.trim() || !collapsed.has(row.key)} disabled={!!search.trim() || locked}
        onClick={() => setCollapsed((prev) => { const next = new Set(prev); if (next.has(row.key)) next.delete(row.key); else next.add(row.key); return next; })}>
        <Icon name={collapsed.has(row.key) && !search.trim() ? "chevronRight" : "chevronDown"} size={16} /><span className="meta-group-name">{row.name}</span>
        {row.badge && <span className="wb-project-badge" data-tone={row.badge.tone}>{row.badge.text}</span>}
        <span className="meta-group-count">{row.count}</span>
      </button> : <button type="button" key={row.entry.path} style={{ top: row.top, height: row.height }} disabled={locked}
        className={`meta-entry ${selected && normalizeBmfPath(selected) === normalizeBmfPath(row.entry.path) ? "is-active" : ""} ${row.entry.error ? "is-broken" : ""}`}
        aria-current={selected && normalizeBmfPath(selected) === normalizeBmfPath(row.entry.path) ? "true" : undefined}
        onClick={() => onSelect(row.entry)} title={row.entry.error ? `${row.entry.path}\n${row.entry.error}` : row.entry.path}>
        <span className="meta-entry-name">{row.entry.displayName || row.entry.name || "(无名)"}</span>
        <span className="meta-entry-sub">{row.entry.name}{row.entry.error ? " · 解析失败" : ` · ${row.entry.entityCount} 实体 / ${row.entry.attrCount} 字段`}</span>
      </button>)}
    </div>
  </div>;
}
