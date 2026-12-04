import type { BmfEntry } from "../../lib/bmf";
import { Button } from "../ui/button";
import { Icon } from "../ui/icon";
import { Menu, MenuItem } from "../ui/Menu";

/**
 * 组件头现在是合并工具行的左半段：名称 / 严重度 / 校验 / 更多。
 * 文件名与草稿计数在页签里，编码与模块等元信息在同步状态胶囊的 tooltip 里——
 * 不再为这些只读信息单开一条 26px 状态脚。
 */
export function MetaHead({
  entry,
  counts,
  busy,
  onRevalidate,
  onNew,
  editing = false,
  onIssues,
  status,
}: {
  entry: BmfEntry;
  counts: { error: number; warn: number; info: number };
  busy: boolean;
  onRevalidate: () => void;
  onNew: () => void;
  editing?: boolean;
  onIssues?: () => void;
  status?: { label: string; tone?: "ok" | "warn" | "bad" | "busy"; detail?: string };
}) {
  return (
    <div className="meta-main-head">
      <div className="meta-head-main min-w-0">
        <h2 className="truncate text-[15px] font-semibold">{entry.displayName || entry.name}</h2>
        {entry.error && <span className="meta-tag meta-tag-danger">解析失败</span>}
      </div>
      <button type="button" className="meta-sev-summary" disabled={editing} onClick={onIssues} aria-label="查看校验问题">
        {counts.error > 0 && <span className="sev-error">{counts.error} 错误</span>}
        {counts.warn > 0 && <span className="sev-warn">{counts.warn} 警告</span>}
        {counts.info > 0 && <span className="sev-info">{counts.info} 提示</span>}
        {!counts.error && !counts.warn && !counts.info && <span>无校验问题</span>}
      </button>
      <Button size="sm" variant="outline" onClick={onRevalidate} disabled={busy || editing} isLoading={busy} loadingText="校验中…">
        <Icon name="shield" size={16} /> 校验
      </Button>
      <Menu portal trigger={(open, toggle) => <button type="button" className="meta-link" aria-label="组件文件信息与操作" aria-haspopup="menu" aria-expanded={open} onClick={toggle}><Icon name="more" size={16} /></button>}>
        {close => <><MenuItem label="新建组件" icon="filePlus" disabled={editing} onClick={() => { close(); onNew(); }} /><p className="meta-file-info">{entry.path}</p></>}
      </Menu>
      {status && <span className="meta-sync-chip" data-tone={status.tone ?? "ok"} title={status.detail ?? status.label}>{status.label}</span>}
    </div>
  );
}
