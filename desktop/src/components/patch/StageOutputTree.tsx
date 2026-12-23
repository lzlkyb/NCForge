import { useMemo, useState } from "react";
import { Icon } from "../ui/icon";
import { baseName } from "../../lib/patchTree";
import { filterPatchOutputs, hasOutputConflict, type OutputGroup } from "../../lib/patchOutputs";

export interface StageOutputProps {
  groups: OutputGroup[];
  picked: ReadonlySet<string>;
  sqls: string[];
  hint: string;
  disabled: boolean;
  onToggleGroup: (paths: string[], on: boolean) => void;
  onChoose: (paths: string[], source: string | null) => void;
}

export function StageOutputTree({ groups, picked, sqls, hint, disabled, onToggleGroup, onChoose }: StageOutputProps) {
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState(false);
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [active, setActive] = useState<string | null>(null);
  const visible = useMemo(() => filterPatchOutputs(groups, picked, query, pending), [groups, picked, query, pending]);
  const byDir = new Map<string, OutputGroup[]>();
  const batch: string[] = [];
  for (const group of visible) {
    const dir = group.path.slice(0, group.path.lastIndexOf("/"));
    const rows = byDir.get(dir);
    if (rows) rows.push(group);
    else byDir.set(dir, [group]);
    if (!folded.has(dir) && group.batchSource) batch.push(group.batchSource);
  }

  const batchPicked = batch.filter(path => picked.has(path)).length;
  const conflicts = groups.filter(group => hasOutputConflict(group, picked)).length;
  const inspected = visible.find(group => group.path === active)
    ?? visible.find(group => hasOutputConflict(group, picked));
  const allFolded = byDir.size > 0 && [...byDir.keys()].every(dir => folded.has(dir));
  const keyword = query.trim().replace(/\\/g, "/").toLowerCase();
  const showChanges = !pending && "changes.md".includes(keyword);
  const visibleSqls = pending ? [] : sqls.filter(path => path.replace(/\\/g, "/").toLowerCase().includes(keyword));

  const setDirectories = (dirs: Iterable<string>, fold: boolean) => setFolded(prev => {
    const next = new Set(prev);
    for (const dir of dirs) {
      if (fold) next.add(dir);
      else next.delete(dir);
    }
    return next;
  });

  if (!groups.length) return <div className="pk-tree-empty" role="status"><Icon name="package" size={20} />{hint}</div>;

  return <>
    <div className="pk-tree-head pk-output-tools">
      <Icon name="package" size={16} />
      <span>ZIP 最终落位</span>
      <label className="pk-search pk-output-filter">
        <input type="search" aria-label="筛选落位" placeholder="筛选路径或来源"
          value={query} onChange={event => setQuery(event.target.value)} />
      </label>
      <label className="pk-output-check">
        <input type="checkbox" checked={pending} onChange={event => setPending(event.target.checked)} />
        只看待处理
      </label>
      <span className="pk-sp" />
      {conflicts > 0 && <span className="pk-pill" data-tone="bad">{conflicts} 处落位冲突</span>}
      <button type="button" className="pk-link" disabled={!byDir.size}
        onClick={() => setDirectories(byDir.keys(), !allFolded)}>
        {allFolded ? "全部展开" : "折叠目录"}
      </button>
    </div>
    <div className="pk-tree pk-output-tree">
      <div className="pk-tn">
        <label className="pk-output-check">
          <input type="checkbox" aria-label="勾选筛选结果"
            ref={node => { if (node) node.indeterminate = batchPicked > 0 && batchPicked < batch.length; }}
            disabled={disabled || batch.length === 0}
            checked={batch.length > 0 && batchPicked === batch.length}
            onChange={event => onToggleGroup(batch, event.target.checked)} />
          <span>当前筛选 · {visible.length} 个落位</span>
        </label>
        <span className="pk-tn-meta">仅批选展开的无冲突产物</span>
      </div>
      {showChanges && <RootOutput name="CHANGES.md" label="自动生成" />}
      {visibleSqls.map(path => <RootOutput key={path} name={baseName(path)} label="SQL 附件" title={path} />)}
      {!visible.length && !visibleSqls.length && !showChanges && <div className="pk-tree-empty" role="status">没有匹配的落位</div>}
      {[...byDir].map(([dir, rows]) => <div key={dir}>
        <div className="pk-tn">
          <button className="pk-tn-name pk-output-path" data-dir type="button" aria-expanded={!folded.has(dir)}
            onClick={() => setDirectories([dir], !folded.has(dir))}>
            <Icon name={folded.has(dir) ? "chevronRight" : "chevronDown"} size={16} />{dir}
          </button>
        </div>
        {!folded.has(dir) && rows.map(group => (
          <OutputRow key={group.path} group={group} picked={picked} active={group === inspected}
            disabled={disabled} onInspect={() => setActive(group.path)} onToggleGroup={onToggleGroup} />
        ))}
      </div>)}
    </div>
    {inspected && <OutputSources group={inspected} picked={picked} disabled={disabled}
      onChoose={(paths, source) => { setActive(inspected.path); onChoose(paths, source); }} />}
  </>;
}

function RootOutput({ name, label, title }: { name: string; label: string; title?: string }) {
  return <div className="pk-tn" title={title}>
    <span className="pk-gh" aria-hidden="true">├─</span>{name}<span className="pk-tn-meta">{label}</span>
  </div>;
}

function OutputRow({ group, picked, active, disabled, onInspect, onToggleGroup }: {
  group: OutputGroup;
  picked: ReadonlySet<string>;
  active: boolean;
  disabled: boolean;
  onInspect: () => void;
  onToggleGroup: StageOutputProps["onToggleGroup"];
}) {
  const [candidate] = group.candidates;
  const multiple = group.candidates.length > 1;
  const selected = group.candidates.filter(source => picked.has(source.source)).length;
  const predicted = group.candidates.every(source => source.predicted);
  const blocked = group.candidates.every(source => source.item.blocked);
  const name = baseName(group.path);

  return <div className="pk-tn pk-output-row" data-selected={active || undefined}>
    <span className="pk-gh" aria-hidden="true">├─</span>
    <input type="checkbox" aria-label={"选中 " + name} checked={selected === 1}
      disabled={disabled || multiple || blocked || predicted}
      onChange={event => onToggleGroup([candidate.source], event.target.checked)} />
    <button type="button" className="pk-tn-name pk-output-path" aria-current={active || undefined}
      title={group.path} onClick={onInspect}>{name}</button>
    {selected > 1 ? <span className="pk-pill" data-tone="bad">落位冲突</span>
      : predicted ? <span className="pk-tn-badge">预测 · 待编译</span>
      : blocked ? <span className="pk-pill" data-tone="warn">不可出包</span>
      : multiple ? <span className="pk-tn-badge">{selected ? "已选来源" : "有可选来源"}</span> : null}
    <span className="pk-tn-meta pk-output-meta" title={multiple ? undefined : candidate.item.rel}>
      {multiple ? group.candidates.length + " 个来源" : candidate.item.rel}
    </span>
  </div>;
}

function OutputSources({ group, picked, disabled, onChoose }: {
  group: OutputGroup;
  picked: ReadonlySet<string>;
  disabled: boolean;
  onChoose: StageOutputProps["onChoose"];
}) {
  const paths = group.candidates.map(source => source.source);
  const selected = paths.filter(path => picked.has(path));
  const [first] = group.candidates;
  const firstError = first.item.problems.find(problem => problem.level === "error")?.text;
  const inspected = paths.length === 1 ? first : selected.length === 1
    ? group.candidates.find(candidate => candidate.source === selected[0]) : undefined;
  const companions = inspected?.item.blocked ? [] : inspected?.entries.filter(path => path !== group.path) ?? [];
  return <div className="pk-detail pk-output-sources">
    <div><strong>落位来源</strong><code className="pk-output-path">{group.path}</code></div>
    {paths.length > 1 ? (
      <div className="pk-output-choices" role="group" aria-label="同一落位的来源">
        {group.candidates.map(source => <button key={source.source} type="button" className="pk-btn"
          disabled={disabled || source.predicted || source.item.blocked}
          title={source.item.problems.find(problem => problem.level === "error")?.text ?? source.entries.join("\n")}
          aria-pressed={selected.length === 1 && selected[0] === source.source}
          onClick={() => onChoose(paths, source.source)}>{source.item.rel}</button>)}
        <button className="pk-btn" type="button" disabled={disabled}
          aria-pressed={selected.length === 0} onClick={() => onChoose(paths, null)}>跳过落位</button>
      </div>
    ) : (
      <div className="pk-output-path">{first.item.rel}{firstError && " · " + firstError}</div>
    )}
    {companions.length > 0 && <div className="pk-output-path">一并选择 {companions.map(baseName).join("、")}</div>}
  </div>;
}
