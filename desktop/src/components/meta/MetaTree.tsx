import type { BmfDetail, BmfEntry } from "../../lib/bmf";
import type { LinkedProject } from "../../lib/linkedProjects";
import type { MetaSelection } from "../../lib/metaEditor";
import { Button } from "../ui/button";
import { Icon } from "../ui/icon";
import { Input } from "../ui/input";
import { MetaResourceList } from "./MetaResourceList";
import { MetaOutline } from "./MetaOutline";
import { TaskFeedback } from "../ui/TaskFeedback";
import { WorkspaceProjectsCard } from "../workspace/WorkspaceProjectsCard";

/**
 * 元数据页左栏：按「所属工程 → 组件」分组的清单。
 *
 * 分组而不是平铺：同一个组件名在依赖工程和主工作区里都可能存在，
 * 平铺时用户分不清点开的是哪一份——发布前拿错文件是这里最贵的错误。
 *
 * v2：分组键从「来源 / 模块」换成「**所属工程**」，与文件树顶行、搜索范围同一份
 * 工作区清单（设计稿 §7）。没有「范围工程」身份——组序 = 清单序，徽标与树顶工程行
 * 共用（无 .classpath / 来路）；新建 / 发布按条目所属工程走（`safe_write_path` 已多根）。
 */
export function MetaTree({
  entries,
  projects,
  root,
  selected,
  search,
  onSearch,
  onSelect,
  onRefresh,
  onNew,
  refreshing,
  elapsedMs,
  cached,
  warnings,
  detail,
  selection,
  locked = false,
  onSelectObject,
}: {
  entries: BmfEntry[];
  /** 工作区工程清单（`workspace_projects`，树顶行同一份）。 */
  projects: LinkedProject[];
  /** 工作区根：只作未知归属的兜底组（清单还没读出来时条目有地方放）。 */
  root: string | null;
  selected: string | null;
  search: string;
  onSearch: (v: string) => void;
  onSelect: (entry: BmfEntry) => void;
  onRefresh: () => void;
  onNew: () => void;
  refreshing: boolean;
  elapsedMs: number;
  cached: number;
  warnings: string[];
  detail?: BmfDetail | null;
  selection?: MetaSelection;
  locked?: boolean;
  onSelectObject?: (selection: MetaSelection) => void;
}) {
  return (
    <aside className="meta-side">
      <div className="meta-side-head">
        <div className="flex items-center gap-2">
          <Icon name="layers" size={16} className="text-primary" />
          <span className="text-[13px] font-semibold">元数据</span>
          <span className="meta-count">{entries.length}</span>
        </div>
        <div className="flex items-center gap-1">
          <Button size="icon" variant="ghost" title="重新索引" aria-label="重新索引" onClick={onRefresh} disabled={refreshing || locked} isLoading={refreshing} loadingText="正在索引元数据">
            <Icon name="refresh" size={16} />
          </Button>
          <Button size="icon" variant="ghost" title="新建组件" onClick={onNew} disabled={locked}>
            <Icon name="filePlus" size={16} />
          </Button>
        </div>
      </div>
      <div className="meta-search">
        <Icon name="search" size={16} className="text-muted-foreground" />
        <Input
          value={search} disabled={locked}
          onChange={(e) => onSearch(e.target.value)}
          placeholder="组件名 / 模块"
          aria-label="搜索元数据组件"
          className="h-7 border-0 bg-transparent px-1 text-[12px] focus-visible:ring-0"
        />
      </div>
      {/* v2：左栏按「所属工程」分组，工程从哪来必须一眼可见——窄条给个数与
          「管理」入口（同一个导入弹框），清单增删不在页面里做第二套语义。 */}
      <WorkspaceProjectsCard variant="strip" />
      <MetaResourceList entries={entries} projects={projects} root={root} selected={selected} search={search} locked={locked} onSelect={onSelect} />
      {detail && selection && onSelectObject && <MetaOutline detail={detail} selection={selection} locked={locked} onSelect={onSelectObject} />}
      {warnings.length > 0 && (
        <details className="meta-warn-list">
          <summary>{warnings.length} 条索引提示</summary>
          <ul>
            {warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </details>
      )}
      <div className="meta-side-foot">
        <TaskFeedback active={refreshing} compact label="正在索引元数据…" />
        {!refreshing && `${(elapsedMs / 1000).toFixed(2)}s · 缓存 ${cached}`}
      </div>
    </aside>
  );
}
