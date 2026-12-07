import { searchProjectsStream, searchWorkspaceStream, type SearchOutcome, type ProjectSearchBatch } from "./search";
import { getWorkspace } from "./workspace";
import { toSearchOptions } from "./searchScope";
import {
  cancelWorkspaceSearch, currentSearchSeq, getSearchForm, nextSearchSeq, pushHistory,
  setSearchForm, setSearchScrollTop, setSearchSelectedKey, workspaceSearchSource,
} from "./searchStore";

const emptyOutcome = (): SearchOutcome => ({ hits: [], filesScanned: 0, filesMatched: 0,
  elapsedMs: 0, truncated: false, scopeDirs: [], missingDirs: [], scopeFallback: false });

/** One query snapshot owns all batches, its final result and replacement eligibility. */
export async function runWorkspaceSearch(root: string | null): Promise<void> {
  const form = getSearchForm();
  if (!form.query.trim() || form.replacing) return;
  cancelWorkspaceSearch();
  const mine = nextSearchSeq(), options = toSearchOptions(form), source = workspaceSearchSource(mine);
  const current = () => mine === currentSearchSeq() && getSearchForm().running;
  setSearchScrollTop(0); setSearchSelectedKey(null);
  setSearchForm({ running: true, resultId: mine, error: null, replaceOutcome: null, outcome: null,
    projectOutcome: null, outcomeRoot: root, outcomeOptions: null, outcomeQuery: null,
    collapsed: [], jarSymbols: null, srcNotes: null, libraryFiles: null, libraryOptions: options });
  const workspace = emptyOutcome();
  const matched = new Set<string>();
  const projects = new Map<string, { project: string; root: string; outcome: SearchOutcome; matched: Set<string> }>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Coalesce bursts into bounded UI updates; do not rebuild the list for every scanned file.
  const publish = () => {
    timer = undefined;
    if (!current()) return;
    if (form.scope === "all") setSearchForm({ projectOutcome: { projects: [...projects.values()].map(p =>
      ({ project: p.project, root: p.root, outcome: { ...p.outcome, hits: [...p.outcome.hits] } })), errors: [], truncated: false, elapsedMs: 0 } });
    else setSearchForm({ outcome: { ...workspace, hits: [...workspace.hits] } });
  };
  const schedule = () => { if (!timer) timer = setTimeout(publish, 60); };
  const projectBatch = (batch: ProjectSearchBatch) => {
    if (!current()) return;
    const item = projects.get(batch.root) ?? { project: batch.project, root: batch.root, outcome: emptyOutcome(), matched: new Set<string>() };
    item.outcome.hits.push(...batch.hits);
    for (const hit of batch.hits) item.matched.add(hit.path);
    item.outcome.filesMatched = item.matched.size;
    projects.set(batch.root, item); schedule();
  };
  try {
    if (!root) {
      root = await getWorkspace();
      if (!current()) return;
      setSearchForm({ outcomeRoot: root });
    }
    if (form.scope === "all") {
      const outcome = await searchProjectsStream(options, projectBatch, source, current);
      if (!current()) return;
      // v2 起「全部工程」也能替换（后端多根写盘），所以这里也要留条件快照——
      // 替换必须按「搜到时的那份条件」执行，不能按表单实时值（见 ReplaceBar）。
      setSearchForm({ projectOutcome: outcome, outcomeOptions: outcome.cancelled || outcome.truncated || options.text.includes("\n") ? null : options,
        outcomeQuery: outcome.cancelled ? null : form.query.trim() });
    } else {
      const outcome = await searchWorkspaceStream(options, hits => {
        if (!current()) return;
        workspace.hits.push(...hits);
        for (const hit of hits) matched.add(hit.path);
        workspace.filesMatched = matched.size;
        schedule();
      }, source, current);
      if (!current()) return;
      setSearchForm({ outcome, outcomeOptions: outcome.cancelled || outcome.truncated || options.text.includes("\n") ? null : options,
        outcomeQuery: outcome.cancelled ? null : form.query.trim() });
    }
    pushHistory(form.query);
  } catch (error) {
    if (current()) setSearchForm({ outcome: null, projectOutcome: null, outcomeRoot: null,
      outcomeOptions: null, outcomeQuery: null, error: String(error) });
  } finally {
    if (timer) clearTimeout(timer);
    if (mine === currentSearchSeq()) setSearchForm({ running: false });
  }
}
