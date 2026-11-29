import { useRef } from "react";
import { isReviewOutdated } from "../../lib/reviewMarks";
import { Icon } from "../ui/icon";
import { SvnCheckbox } from "./SvnCheckbox";
import { isMarkable, keyOf, letterTone, svnStatusLabel, type ChangeItem } from "../../lib/svn";
import { clearSvnPicked, getSvnDraft, isSvnCommittable, isSvnPicked, selectSvnPaths, selectSvnReviewed, setSvnMessage, toggleSvnPicked, undoSvnSelection, useSvnDraft } from "../../lib/svnDraft";
import { projectNameOf } from "../../lib/svnList";
import { useRequirements } from "../../lib/requirements";
import { requirementsForPaths } from "../../lib/reqGroups";
import type { LinkedProject } from "../../lib/linkedProjects";
export function CommitPanel({ items, root = "", outdated, reviewed = new Set<string>(), busy, onSubmit, onCancel, onSelect, onPatch, projects }: { items: ChangeItem[]; root?: string; reviewed?: ReadonlySet<string>; outdated?: ReadonlySet<string>; busy: boolean; onSubmit: (message: string, paths: string[]) => void; onCancel: () => void; onSelect?: (item: ChangeItem) => void; onPatch?: (paths: string[]) => void; projects?: readonly LinkedProject[] }) {
  const draft = useSvnDraft(root), sending = useRef(false);
  const { view: reqs } = useRequirements();
  // 多工程：勾选 / 待确认按文件归属根各记各的（F8）。草稿模块是全局发布，
  // 任一根变化都会重渲染本面板，直接读即可，不必每根挂一个 useSvnDraft。
  const draftRootOf = (f: ChangeItem) => f.root || root;
  const draftOf = (f: ChangeItem) => getSvnDraft(draftRootOf(f));
  const files = items.filter(isSvnCommittable), chosen = files.filter(f => isSvnPicked(draftOf(f).picked,f.path));
  const requirements = requirementsForPaths(reqs,chosen.map(file => file.path));
  const hasMixed = Object.values(requirements).some(names => names.length > 1);
  const reviewedCount = files.filter(f => reviewed.has(keyOf(f.path))).length;
  // 涉及的全部工程根（保持出现顺序）：批量勾选要逐根写，selectSvnPaths 只认
  // 那个根 available 里的路径，混在一起传会被静默滤掉。
  const fileRoots = [...new Map(files.map(f => [keyOf(draftRootOf(f)), draftRootOf(f)])).values()];
  const unknown = chosen.some(f => draftOf(f).unknown);
  const reviewState = (file: ChangeItem) => {
    if (!isMarkable(file)) return "无需审查";
    if (reviewed.has(keyOf(file.path))) return "已审";
    if (outdated?.has(keyOf(file.path)) || isReviewOutdated(file.path)) return "需重审";
    return "未审";
  };
  const states = chosen.map(reviewState);
  const summary = ["已审", "未审", "需重审", "无需审查"].flatMap(state => {
    const count = states.filter(value => value === state).length;
    return count ? [`${state} ${count}`] : [];
  });
  const untracked = chosen.filter(f => f.letter === "?").length;
  const added = chosen.filter(f => f.letter === "A").length;
  const conflicts = items.filter(f => !f.ignored && ["C", "~"].includes(f.letter)).length;
  // 多工程：文件清单按归属工程分组（F9）——同名录目跨工程会并到一行，
  // 用户分不清待提交的到底是哪个工程的 hotspot。
  const nameOf = projectNameOf(projects ?? []);
  const groups = new Map<string,ChangeItem[]>();
  for (const f of chosen) {
    const group = groups.get(draftRootOf(f));
    if (group) group.push(f); else groups.set(draftRootOf(f),[f]);
  }
  const blocked = !root ? "先打开 SVN 工作副本" : unknown ? "请先核实上次提交结果" : busy ? "等待当前操作完成" : !chosen.length ? "先勾选要提交的文件" : !draft.message.trim() ? "填写提交说明后可提交" : null;
  const selectAll = () => { for (const r of fileRoots) selectSvnPaths(r, files.filter(f => draftRootOf(f) === r).map(f => f.path), true); };
  const submit = () => {
    if (blocked || sending.current) return;
    // 同帧点击与快捷键共用保护；整个异步链由工作副本写锁接管。
    sending.current = true; onSubmit(draft.message.trim(),chosen.map(f => f.path)); queueMicrotask(() => { sending.current = false; });
  };
  return <section className="vc-commit" aria-label="本次提交">
    <div className="vc-bar"><Icon name="upload" size={16} /><b>本次提交</b><span className="vc-sp" /><button type="button" className="vc-btn vc-btn-icon" aria-label="收起提交区" onClick={onCancel}><Icon name="close" size={16} /></button></div>
    <div className="vc-commit-body">
      <label className="vc-label" htmlFor="svn-commit-message">提交说明<span className="vc-sp" /><span className="vc-hint">草稿自动保留</span></label>
      <textarea id="svn-commit-message" className="vc-msg" aria-label="提交说明" value={draft.message} disabled={!root || busy || !!draft.unknown} placeholder="说明这次修改的内容与原因" spellCheck={false} onChange={e => setSvnMessage(root,e.target.value)} onKeyDown={e => { if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return; if (e.ctrlKey && e.key === "Enter") { e.preventDefault(); submit(); } }} />
      <div className="vc-commit-summary"><b>已选 {chosen.length} / {files.length} 个文件</b><span>{summary.join(" · ") || "在文件清单勾选本次提交内容"}</span></div>
      {!!conflicts && <div className="vc-alert" data-tone="warn"><Icon name="alertTriangle" size={16} /><span>{conflicts} 项冲突或受阻改动已排除。</span></div>}
      {hasMixed && <div className="vc-alert" data-tone="warn"><Icon name="alertTriangle" size={16}/><span>含混改文件。SVN 按整文件提交，请核对下方涉及的需求。</span></div>}
      {(untracked > 0 || added > 0) && <p className="vc-hint">
        {added > 0 && `${added} 个新增文件已加入 SVN，等待提交。`}
        {untracked > 0 && `${untracked} 个未跟踪文件将在提交时加入 SVN。`}
      </p>}
      <div className="vc-selection-tools">
        <SvnCheckbox label="选择全部可提交文件" checked={files.length > 0 && chosen.length === files.length} mixed={chosen.length > 0 && chosen.length < files.length} disabled={busy || unknown || !files.length} onChange={() => chosen.length === files.length ? fileRoots.forEach(r => clearSvnPicked(r)) : selectAll()} />
        <button type="button" className="vc-chip" disabled={busy || unknown || !files.length} onClick={selectAll}>全选</button>
        <button type="button" className="vc-chip" disabled={busy || unknown || !chosen.length} onClick={() => fileRoots.forEach(r => clearSvnPicked(r))}>清空</button>
        <button type="button" className="vc-chip" disabled={busy || unknown || !reviewedCount} title={reviewedCount ? "用工作副本的全部已审文件替换当前选择" : "没有可提交的已审文件，保留当前选择"} onClick={() => fileRoots.forEach(r => selectSvnReviewed(r,reviewed))}>选择已审 {reviewedCount}</button>
        {draft.selectionUndo && <button type="button" className="vc-chip" disabled={busy || unknown} onClick={() => undoSvnSelection(root)}>撤销选择</button>}
      </div>
      <div className="vc-commit-files">
        {[...groups].map(([at, entries]) => <div key={at}>
          <div className="vc-commit-module" title={`${nameOf(at)} · ${at}`}><span className="vc-commit-project">{nameOf(at)}</span><span>{entries.length}</span></div>
          {entries.map(f => {
            const state = reviewState(f);
            return <div className="vc-commit-file" key={f.path}>
              <SvnCheckbox label={`提交 ${f.rel}`} checked disabled={busy || unknown} onChange={() => toggleSvnPicked(draftRootOf(f),f.path)} />
              <span className="vc-badge vc-badge-label" data-st={letterTone(f.letter)} title={`SVN ${f.letter}`}>{svnStatusLabel[f.letter]}</span>
              <button type="button" className="vc-commit-path" title={f.rel} onClick={() => onSelect?.(f)}>{f.rel}</button>
              <span className="vc-commit-review" data-outdated={state === "需重审" || undefined} title={state === "需重审" ? "文件在审查后发生变化" : undefined}>{state}</span>
              {(requirements[keyOf(f.path)]?.length ?? 0) > 1 && <span className="vc-commit-mixed vc-hint">混改 · {requirements[keyOf(f.path)].join("、")}</span>}
            </div>;
          })}
        </div>)}
      </div>
      {!chosen.length && <div className="vc-empty"><Icon name="check" size={24} /><span>尚未选择文件<br />选择范围会跨筛选保留</span></div>}
      <p className="vc-hint">提交包含磁盘上的内容；未保存编辑会在提交前确认。</p>
    </div>
    <div className="vc-commit-foot"><span className="vc-hint" id="svn-commit-reason">{blocked ?? "Ctrl+Enter 提交"}</span><span className="vc-sp" /><button type="button" className="vc-btn vc-btn-primary" aria-describedby="svn-commit-reason" disabled={!!blocked} onClick={submit}>{busy ? <Icon name="spinner" size={16} className="animate-spin" /> : <Icon name="upload" size={16} />}{busy ? "处理中…" : `提交 ${chosen.length} 个文件`}</button></div>
    {onPatch && <div className="vc-commit-foot"><button type="button" className="vc-btn" disabled={busy || !chosen.length || unknown} onClick={() => onPatch(chosen.map(file => file.path))}><Icon name="package" size={16}/>预览 NC 补丁</button></div>}
  </section>;
}
