import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Icon } from "../ui/icon";
import type { SearchForm } from "../../lib/searchStore";
import {
  setSearchScrollTop,
  getSearchSelectedKey,
  setSearchSelectedKey,
} from "../../lib/searchStore";
import { buildResultView, groupByProject, type ResultHit } from "../../lib/searchResults";
import { VirtualSearchRows } from "./VirtualSearchRows";
import { ResultFile } from "./ResultFile";
import { SearchProjectHeader } from "./SearchProjectHeader";
import { nextSearchEntry, resultHitKey, searchEntries } from "../../lib/searchNavigation";
import { SourceContextPreview } from "../workspace/SourceContextPreview";
import { useSearchResultScroll } from "../../hooks/useSearchResultScroll";
import { SearchEmpty as Empty } from "./SearchEmpty";
import { SearchResultViewport } from "./SearchResultViewport";

/**
 * 搜索结果区：汇总行 + 按工程 / 文件分组的结果。
 *
 * 现在住在文件页侧栏（和 VS Code 一样窄）：每条只给「行号 + 截断的整行代码」，
 * 完整内容点开后在编辑器里看。宽度不够时汇总行换行，不做横向滚动。
 *
 * 「全部工程」结果按工程分段：同一个 `util.java` 可能同时出现在两个工程里，
 * 不标工程的话两段完全一样，点开哪个全凭猜。组件范围只搜一个工程，结果也带一行
 * 归属头（`ownerName`）——v4 起工作区里并排显示着多个工程，「这堆命中到底是谁家的」
 * 要能一眼看出。
 */
export function SearchResults({
  form,
  update,
  loading,
  onOpen,
  onEdit,
  resolvePath,
  embedded = false,
  supplements,
  ownerName,
}: {
  supplements?: ReactNode;
  embedded?: boolean;
  form: SearchForm;
  update: (patch: Partial<SearchForm>) => void;
  loading: boolean;
  onOpen: (hit: ResultHit) => void;
  /** 打开「编辑匹配」轻量多缓冲；结果过期或没工作区时由调用方不传。 */
  onEdit?: () => void;
  resolvePath?: (hit: ResultHit) => string | null;
  /** 当前工程身份名（组件范围的结果归属；「全部工程」自带工程段，不用传）。 */
  ownerName?: string;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const { scope, outcome, projectOutcome, outcomeRoot } = form;
  const view = useMemo(() => buildResultView({ scope, outcome, projectOutcome, outcomeRoot }), [scope, outcome, projectOutcome, outcomeRoot]);
  const all = form.scope === "all";

  const identity = form.resultId ?? (all ? form.projectOutcome : form.outcome);
  const [selection, setSelection] = useState<{ identity: unknown; key: string; preview: boolean } | null>(() => { const key = getSearchSelectedKey(); return key ? { identity, key, preview: false } : null; });
  const [expandedIdentity, setExpandedIdentity] = useState<unknown>(null);
  const expanded = !!identity && expandedIdentity === identity;
  useSearchResultScroll(listRef, identity);
  const groups = useMemo(() => view?.groups ?? [], [view]);
  const entries = useMemo(() => searchEntries(groups), [groups]);
  const selected = selection?.identity === identity ? entries.find(entry => entry.key === selection.key) : null;
  const previewPath = selected && selection?.preview ? resolvePath?.(selected.hit) : null;
  const collapsed = new Set(form.collapsed);
  const toggleCollapse = (key: string) => {
    update({
      collapsed: collapsed.has(key)
        ? form.collapsed.filter((p) => p !== key)
        : [...form.collapsed, key],
    });
  };
  const allCollapsed = groups.length > 0 && groups.every((g) => collapsed.has(g.key));
  const choose = (group: typeof groups[number], hit: ResultHit, preview = false) => {
    const key = resultHitKey(group, hit);
    setSearchSelectedKey(key);
    setSelection({ identity, key, preview });
    if (collapsed.has(group.key)) update({ collapsed: form.collapsed.filter(key => key !== group.key) });
  };
  const navigate = (direction: -1 | 1, open = false) => {
    const entry = nextSearchEntry(entries, selected?.key ?? null, direction);
    if (!entry) return;
    choose(entry.group, entry.hit, !!previewPath);
    if (open) onOpen(entry.hit);
  };
  useLayoutEffect(() => {
    if (!selected) return;
    const element = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-hit-key]") ?? [])].find(el => el.dataset.hitKey === selected.key);
    element?.scrollIntoView?.({ block: "nearest" });
  }, [selected, form.collapsed, expanded]);
  const sections = useMemo(() => (all ? groupByProject(groups) : []), [all, groups]);

  const noHits = view !== null && view.summary.hits === 0;
  const currentRoot = view?.outcomeRoot;
  // 空态文案要说清「回车会搜哪儿」：组件范围下不能念成全部工程
  const scopeLabel = all
    ? "全部显示工程"
    : form.scope === "component" && form.component
      ? `组件 ${form.component}`
      : "整个工程";

  // 组件范围的归属头：与「全部工程」的工程段同一枚组件、同一套信息——
  // 工程名 + 工程根。没有结果时不画（空态自己会解释范围）。
  const ownerHeader = !all && ownerName && groups.length > 0 ? (
    <SearchProjectHeader project={ownerName} root={currentRoot ?? undefined} hits={view?.summary.hits ?? 0} />
  ) : null;

  return (
    <SearchResultViewport embedded={embedded} expanded={expanded} onClose={() => setExpandedIdentity(null)}>
      {entries.length > 0 && <div className="dw-search-actions" aria-label="搜索结果导航">
        <button type="button" onClick={() => navigate(-1, true)} disabled={selected === entries[0]}>上一结果</button>
        <button type="button" onClick={() => navigate(1, true)} disabled={selected === entries[entries.length - 1]}>下一结果</button>
        <span>{selected ? `${entries.indexOf(selected) + 1} / ${entries.length}` : "↑↓ 选择 · Enter 打开"}</span>
        {!embedded && <button type="button" className="dw-search-expand" aria-pressed={expanded} onClick={() => setExpandedIdentity(expanded ? null : identity)}>{expanded ? "恢复侧栏" : "展开结果"}</button>}
      </div>}
      {loading && <div className="qp-sec" role="status">搜索中… · 正在扫描，命中分批显示</div>}
      {/* ── 汇总行 ── */}
      {view && (
        <div className="flex flex-shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-border px-3 py-1.5 text-[12px]">
          <span>
            <b>{view.summary.hits}</b> 处 · <b>{view.summary.filesMatched}</b> 个文件
            {all && view.summary.projects > 0 && <> · {view.summary.projects} 个工程</>}
          </span>
          <span className="text-muted-foreground">
            扫描 {view.summary.filesScanned} 个文件 · {(view.summary.elapsedMs / 1000).toFixed(1)}s
          </span>
          {view.summary.truncated && (
            <span className="rounded bg-warning/15 px-1.5 py-0.5 text-[11px] text-warning-ink">
              搜索范围未查全
            </span>
          )}
          <span className="flex-1" />
          {onEdit && (view?.summary.hits ?? 0) > 0 && (
            <button
              type="button"
              onClick={onEdit}
              title="把全部命中行放进一张可编辑预览，改完一次写回（按命中所属工程各自写盘）"
              className="text-[12px] font-semibold text-primary hover:underline"
            >
              编辑匹配
            </button>
          )}
          {groups.length > 0 && (
            <button
              type="button"
              onClick={() => update({ collapsed: allCollapsed ? [] : groups.map((g) => g.key) })}
              className="text-[12px] font-semibold text-primary hover:underline"
            >
              {allCollapsed ? "全部展开" : "全部折叠"}
            </button>
          )}
        </div>
      )}

      {/* ── 范围说明：组件目录不存在 / 回落成整个工作区 ── */}
      {view?.scopeNote && (
        <div className="flex flex-shrink-0 items-start gap-1.5 border-b border-border bg-warning/10 px-3 py-1.5 text-[11.5px] leading-relaxed">
          <Icon name="alertTriangle" size={16} className="mt-0.5 flex-shrink-0 text-warning-ink" />
          <span className="break-all text-warning-ink">{view.scopeNote}</span>
        </div>
      )}

      {/* ── 结果区 ── */}
      <div
        ref={listRef}
        tabIndex={0}
        aria-label="搜索结果列表"
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || (event.target as HTMLElement).closest("input,textarea,select")) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); navigate(event.key === "ArrowDown" ? 1 : -1); }
          // 🔴 命中行本身是 button，而 `navigate` 只 scrollIntoView **不移焦点**：
          // 焦点停在某条命中上按 ↑↓ 换选中后，event.target 仍是那条旧 button。
          // 只判 `target === currentTarget` 会让 Enter 走原生 click **打开旧命中**。
          // 这半条 `closest("[data-hit-key]")` v0.5.0 就有，别删（有回归测试钉）。
          else if (event.key === "Enter" && selected && (event.target === event.currentTarget || (event.target as HTMLElement).closest("[data-hit-key]"))) { event.preventDefault(); onOpen(selected.hit); }
        }}
        onScroll={(e) => setSearchScrollTop(e.currentTarget.scrollTop)}
        className="min-h-0 flex-1 overflow-auto"
      >
        {!view && !form.error && (
          <Empty
            title={
              loading
                ? "搜索中…"
                : all
                  ? "输入关键字，回车搜索全部显示工程"
                  : `输入关键字，回车搜索${scopeLabel}`
            }
            hint={
              loading
                ? all
                  ? "正在逐个扫描显示工程；机械盘上可能要几十秒"
                  : "首次要读几千个文件，冷缓存约 20 秒；同样的词再搜一次通常不到 2 秒"
                : all
                  ? "默认搜索工作区里的全部显示工程；替换按命中文件所属工程各自写盘"
                  : "支持正则（.*）、整词、文件过滤；搜索词历史会留最近 10 条"
            }
          />
        )}

        {view && noHits && view.summary.truncated && (
          // 超时才是真问题：这时「没有找到」是假话，后面的文件根本没读。
          <Empty
            title="已扫描的文件中没有找到匹配"
            hint={`搜索范围未查全。已扫描 ${view.summary.filesScanned} 个文件，可${all ? "切到「组件」或" : ""}增加文件过滤（如 *.java）后重试。`}
          />
        )}

        {view && noHits && !loading && !view.summary.truncated && (
          <Empty
            title={`没有找到 “${form.outcomeQuery ?? form.query.trim()}”`}
            hint={
              all
                ? `已搜索 ${view.summary.projects} 个工程。可以切到「组件」缩小范围${
                    view.errors.length > 0 ? "；另有工程读取失败，命中可能没进来" : ""
                  }`
                : form.include.trim()
                  ? `当前有文件过滤「${form.include.trim()}」，去掉它可能就搜到了`
                  : "试试：换关键词 / 关掉「整词」/ 关掉「Aa」"
            }
          />
        )}

        {/* 读取失败的工程：其余工程的结果仍然有效，不能因此整页报错 */}
        {view && view.errors.length > 0 && (
          <div className="border-b border-border bg-warning/10 px-3 py-2 text-[11.5px] leading-relaxed">
            <div className="flex items-center gap-1.5 font-semibold text-warning-ink">
              <Icon name="alertTriangle" size={16} className="flex-shrink-0" />
              {view.errors.length} 个工程没搜成
            </div>
            {view.errors.map((e) => (
              <div key={e} className="break-all text-muted-foreground">
                {e}
              </div>
            ))}
          </div>
        )}

        {entries.length > 200 ? (
          <>
            {ownerHeader}
            <VirtualSearchRows groups={groups} all={all} collapsed={form.collapsed} listRef={listRef} selectedKey={selected?.key} onToggle={toggleCollapse} onOpen={(g,h) => { choose(g,h); onOpen(h); }} onPreview={resolvePath ? (g,h) => choose(g,h,true) : undefined} />
          </>
        ) : (
          <>
        {all &&
          sections.map((sec) => (
            <section key={sec.root} aria-label={`工程 ${sec.project}`}>
              <SearchProjectHeader
                project={sec.project}
                root={sec.root}
                hits={sec.hits}
                scope={currentRoot != null && sec.root.toLowerCase() === currentRoot.toLowerCase()}
              />
              {sec.groups.map((g) => (
                <ResultFile
                  key={g.key}
                  group={g}
                  collapsed={collapsed.has(g.key)}
                  onToggle={() => toggleCollapse(g.key)}
                  selectedKey={selected?.key}
                  onOpen={hit => { choose(g, hit); onOpen(hit); }}
                  onPreview={resolvePath ? hit => choose(g, hit, true) : undefined}
                />
              ))}
            </section>
          ))}

        {!all && ownerHeader}
        {!all &&
          groups.map((g) => (
            <ResultFile
              key={g.key}
              group={g}
              collapsed={collapsed.has(g.key)}
              onToggle={() => toggleCollapse(g.key)}
              selectedKey={selected?.key}
              onOpen={hit => { choose(g, hit); onOpen(hit); }}
              onPreview={resolvePath ? hit => choose(g, hit, true) : undefined}
            />
          ))}
          </>
        )}
        {supplements}
      </div>
      {previewPath && selected && <SourceContextPreview path={previewPath} line={selected.hit.line} identity={identity} originLabel="搜索结果" onOpen={() => onOpen(selected.hit)} onClose={() => setSelection({ identity, key: selected.key, preview: false })} />}
      {selected && selection?.preview && !previewPath && <div className="wb-panel-note" role="status">结果所属的工作区已变更，请重新搜索后预览。</div>}
    </SearchResultViewport>
  );
}
