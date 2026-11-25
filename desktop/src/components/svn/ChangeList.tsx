import { useEffect, useMemo, useRef } from "react";
import { Icon } from "../ui/icon";
import { Menu, MenuItem } from "../ui/Menu";
import { SvnFileRows } from "./SvnFileRows";
import { ReqGroupRows } from "./ReqGroupRows";
import { ReqJournalHint } from "./ReqJournalHint";
import { useRequirements } from "../../lib/requirements";
import type { FileBlocks } from "../../hooks/useReqBlocks";
import { keyOf, reviewProgress, type ChangeItem, type ChangesView } from "../../lib/svn";
import { SVN_FILTERS, projectNameOf, svnFilterCounts, svnGroupKey, svnProjectSections, svnVisibleGroups } from "../../lib/svnList";
import { setSvnListPrefs, useSvnListPrefs } from "../../lib/svnListPrefs";
import { clearSvnPicked, getSvnDraft, isSvnCommittable, selectSvnReviewed, undoSvnSelection } from "../../lib/svnDraft";
import type { LinkedProject } from "../../lib/linkedProjects";

export function ChangeList({ view, reviewed, outdated, selected, loading, error, onSelect, showIgnored, onToggleIgnored, root = "", picked = new Set<string>(), busy = false, onOpenFile, onMarkReqAll, projects }: { view: ChangesView; reviewed: Set<string>; outdated?: ReadonlySet<string>; selected: string | null; loading: boolean; error: string | null; onSelect: (item: ChangeItem) => void; showIgnored: boolean; onToggleIgnored: () => void; root?: string; picked?: ReadonlySet<string>; busy?: boolean; onOpenFile?: (path: string) => void; onMarkReqAll?: (reqId: string, items: ChangeItem[], blocks: Map<string, FileBlocks>) => void; projects?: readonly LinkedProject[] }) {
  const prefs = useSvnListPrefs(root), list = useRef<HTMLDivElement>(null), reqs = useRequirements();
  const byReq = prefs.groupBy === "req", hasReqs = useMemo(() => reqs.view.reqs.some(r => r.status === "open"), [reqs.view.reqs]);
  const initialScroll = useRef(prefs.scroll);
  const groups = useMemo(() => svnVisibleGroups(view,prefs.filter,prefs.search,prefs.sort,showIgnored,reviewed,picked,outdated),[view,prefs,showIgnored,reviewed,picked,outdated]);
  // v2：按模块分组时外面再套一层工程段（段头 = 工程名 + wc 根）——两个工程
  // 可能有同名录目，不分段用户分不清那行改动是谁的（F9）。
  const sections = useMemo(() => svnProjectSections(groups), [groups]);
  const nameOf = useMemo(() => projectNameOf(projects ?? []), [projects]);
  // 菜单里的批量选择动作（选择已审 / 清空 / 撤销）覆盖面板上出现过的全部工程根：
  // picked 是跨根合并集，只动会话根会「计数换了但文件还在」，用户以为没生效。
  const menuRoots = useMemo(() => {
    const byKey = new Map<string, string>();
    if (root) byKey.set(keyOf(root), root);
    for (const section of sections) if (section.root) byKey.set(keyOf(section.root), section.root);
    return [...byKey.values()];
  }, [root, sections]);
  const canUndo = menuRoots.some(at => getSvnDraft(at).selectionUndo);
  // 按需求分组时模块折叠不生效（折叠的是需求组，在 ReqGroupRows 里管）。
  const visibleFiles = useMemo(() => groups.filter(group => byReq || !prefs.closed.includes(svnGroupKey(group))).flatMap(group => group.items), [groups, prefs.closed, byReq]);
  // 选中行与 tabStop 一起算：几千项时这个 find 不该每次渲染都跑一遍（滚动、输入搜索词都会触发渲染）。
  const { selectedRow, tabStop } = useMemo(() => {
    const hit = selected === null ? null : keyOf(selected);
    const row = hit === null ? undefined : visibleFiles.find(item => keyOf(item.path) === hit)?.path;
    return { selectedRow: row, tabStop: row ?? visibleFiles[0]?.path };
  }, [visibleFiles, selected]);
  // 「选择已审 N」的可用数：只数能进提交清单的文件。原来是一趟 reduce+filter，每次渲染都跑。
  const reviewedCount = useMemo(() => {
    let n = 0;
    for (const group of view.groups) for (const item of group.items) if (isSvnCommittable(item) && reviewed.has(keyOf(item.path))) n++;
    return n;
  }, [view, reviewed]);
  // ignored 过滤只取决于 view；进度只取决于过滤后的分组与 reviewed。两级 memo 让「标记一条已审」
  // 只重扫一遍进度，而不是把整份分组重建一次（原写法每次渲染都 map+filter 出全新的组和数组）。
  const markableView = useMemo(() => ({ ...view, groups: view.groups.map(g => ({ ...g, items: g.items.filter(it => !it.ignored) })) }), [view]);
  const progress = useMemo(() => reviewProgress(markableView, reviewed), [markableView, reviewed]);
  // 筛选片计数一趟算完并记住：输入搜索词、滚动等无关渲染不再把几千行过 7 遍
  const counts = useMemo(() => svnFilterCounts(view.groups.flatMap(g => g.items).filter(it => showIgnored || !it.ignored),reviewed,picked,outdated),[view,showIgnored,reviewed,picked,outdated]);
  const chips: (keyof typeof SVN_FILTERS)[] = ["all","unreviewed","outdated","picked"];
  if (counts.conflict) chips.push("conflict");
  if (!chips.includes(prefs.filter)) chips.push(prefs.filter);
  useEffect(() => { const el = list.current; if (el) el.scrollTop = initialScroll.current; return () => { if (el) setSvnListPrefs(root,{scroll:el.scrollTop}); }; },[root]); // 滚动只在离开时落盘，避免每个滚动帧写本地存储。
  // 设计稿拍板 2：用户没亲手选过分组方式时，第一次出现需求就自动切到按需求。
  useEffect(() => { if (root && hasReqs && !prefs.groupChosen && !byReq) setSvnListPrefs(root,{groupBy:"req"}); },[root,hasReqs,prefs.groupChosen,byReq]);
  useEffect(() => {
    if (selectedRow) {
      list.current?.querySelector('[data-file-row][aria-pressed="true"]')?.scrollIntoView?.({ block: "nearest" });
    }
  }, [selectedRow]);
  return <aside className="vc-chg">
    <div className="vc-chg-top">
      <div className="vc-list-title"><b>本地改动 · {view.shown}</b>
        <span className="vc-mini-seg" role="group" aria-label="分组方式">{([["module","按模块"],["req","按需求"]] as const).map(([g,label]) => <button key={g} type="button" aria-pressed={prefs.groupBy === g} data-on={prefs.groupBy === g || undefined} onClick={() => setSvnListPrefs(root,{groupBy:g,groupChosen:true})}>{label}</button>)}</span>
        <Menu portal width="w-56" trigger={(open,toggle)=><button type="button" className="vc-btn vc-btn-sm" aria-label="筛选与清单操作" aria-haspopup="menu" aria-expanded={open} onClick={toggle}><Icon name="settings" size={13}/></button>}>
          {close=><>
            {(Object.keys(SVN_FILTERS) as (keyof typeof SVN_FILTERS)[]).map(f=><MenuItem key={f} label={`${SVN_FILTERS[f]} ${counts[f]}`} checked={prefs.filter===f} onClick={()=>{setSvnListPrefs(root,{filter:f});close();}}/>)}
            <MenuItem label="按文件路径排序" checked={prefs.sort==="path"} onClick={()=>{setSvnListPrefs(root,{sort:"path"});close();}}/>
            <MenuItem label="按最近改动排序" checked={prefs.sort==="mtime"} onClick={()=>{setSvnListPrefs(root,{sort:"mtime"});close();}}/>
            <MenuItem label={`选择已审 ${reviewedCount}`} hint={reviewedCount ? "替换当前选择" : "没有可提交的已审文件"} disabled={busy || loading || !reviewedCount} onClick={()=>{for (const at of menuRoots) selectSvnReviewed(at,reviewed);close();}}/>
            <MenuItem label="清空选择" disabled={busy || !picked.size} onClick={()=>{for (const at of menuRoots) clearSvnPicked(at);close();}}/>
            {canUndo && <MenuItem label="撤销选择" disabled={busy} onClick={()=>{for (const at of menuRoots) undoSvnSelection(at);close();}}/>}
            <MenuItem label={`显示构建产物 ${view.ignored}`} checked={showIgnored} onClick={()=>{onToggleIgnored();close();}}/>
          </>}
        </Menu>
      </div>
      <div className="vc-search" data-focus-container>
        <Icon name="search" size={13} /><input aria-label="筛选版本控制文件" value={prefs.search} onChange={e => setSvnListPrefs(root,{search:e.target.value})} placeholder="搜索文件、路径或模块" spellCheck={false} />
        {prefs.search && <button type="button" aria-label="清除文件筛选" onClick={() => setSvnListPrefs(root,{search:""})}><Icon name="close" size={12} /></button>}
      </div>
      <div className="vc-chips" aria-label="改动筛选">
        {chips.map(f => <button key={f} type="button" className="vc-chip" aria-pressed={prefs.filter === f} data-on={prefs.filter === f || undefined} onClick={() => setSvnListPrefs(root,{filter:f})}>{SVN_FILTERS[f]}<span className="n">{counts[f]}</span></button>)}
      </div>
    </div>
    <div className="vc-list" ref={list}>
      {byReq && <ReqJournalHint view={reqs.view} loaded={reqs.loaded} />}
      {loading && !view.total && <div className="vc-empty" role="status"><Icon name="spinner" size={20} className="animate-spin" /><div>正在扫描工作副本…<br />完成后显示真实改动</div></div>}
      {error && !loading && <div className="vc-alert" data-tone="warn"><Icon name="alert" size={14} /><span>{view.total ? "扫描失败，以下是上次结果。" : "尚未取得改动结果。"}请在上方重试。</span></div>}
      {!error && !groups.length && !(loading && !view.total) && <div className="vc-empty"><Icon name="check" size={24} /><div>{!view.total ? "工作副本没有本地改动" : !view.shown && view.ignored ? "只有构建产物，没有源码改动" : "当前筛选没有匹配文件"}</div>{view.total > 0 && <button type="button" className="vc-btn" onClick={() => setSvnListPrefs(root,{search:"",filter:"all"})}>清除筛选</button>}</div>}
      {byReq && groups.length > 0 && <ReqGroupRows items={visibleFiles} reqs={reqs.view} root={root} closed={prefs.closed} selected={selected} tabStop={tabStop} reviewed={reviewed} outdated={outdated} picked={picked} busy={busy} sort={prefs.sort} onSelect={onSelect} onOpenFile={onOpenFile} onMarkAll={onMarkReqAll} />}
      {!byReq && sections.map(section => {
        const name = nameOf(section.root);
        return <section key={keyOf(section.root || "")} className="vc-project" aria-label={`工程 ${name}`}>
          <div className="vc-project-head">
            <Icon name="folder" size={13} />
            <span className="vc-project-name" title={name}>{name}</span>
            <span className="vc-project-root" title={section.root}>{section.root}</span>
            <span className="n">{section.groups.reduce((n,g) => n + g.items.length, 0)}</span>
          </div>
          {section.groups.map(group => <SvnFileRows key={svnGroupKey(group)} group={group} closed={prefs.closed.includes(svnGroupKey(group))} onToggleGroup={() => setSvnListPrefs(root,{closed:prefs.closed.includes(svnGroupKey(group)) ? prefs.closed.filter(s => s !== svnGroupKey(group)) : [...prefs.closed,svnGroupKey(group)]})} selected={selected} tabStop={tabStop} reviewed={reviewed} outdated={outdated} picked={picked} root={root} busy={busy} sort={prefs.sort} onSelect={onSelect} onOpenFile={onOpenFile} />)}
        </section>;
      })}
    </div>
    <div className="vc-chg-foot">
      <div className="vc-list-summary"><button type="button" className="vc-chip" onClick={()=>setSvnListPrefs(root,{filter:"reviewed"})}>已审 {progress.done}/{progress.total}</button><button type="button" className="vc-chip" onClick={() => setSvnListPrefs(root,{filter:"picked",search:""})}>已选 {picked.size}</button></div>
    </div>
  </aside>;
}
