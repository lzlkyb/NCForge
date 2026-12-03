import { useState } from "react";
import { Icon } from "../ui/icon";
import { BusyIndicator } from "../ui/BusyIndicator";
import { Menu, MenuItem } from "../ui/Menu";
import { ServiceLogPurgeDialog } from "./ServiceLogPurgeDialog";
import type { LogPanelForm } from "../../lib/logPanelStore";
import { formatBytes, type LogCounts } from "../../lib/serverLog";
import type { RefObject } from "react";

interface Props {
  form: LogPanelForm; set: (patch: Partial<LogPanelForm>) => void; counts: LogCounts; matchedCount: number;
  matchIndex: number; matchCount: number; onMatch: (direction: number) => void; findRef: RefObject<HTMLInputElement>; findButtonRef: RefObject<HTMLButtonElement>;
  previous: boolean; busy: string | null; selected: string; onCopy: () => void; onCopySelection: () => void;
  onClear: () => void; onExport: (complete: boolean) => void; onReload: () => void; onFollow: () => void;
  /** 清空磁盘日志内容；`archive` 为真时连上次运行的归档一起删。 */
  target: "middleware" | "client"; logSize: number; onPurge: (archive: boolean) => void;
  /** 底栏并进工具行后由这里承载：行数、字节范围、更早、回到最新。 */
  count: number; loadedSize: number; start: number; end: number; historical: boolean;
  updatedAt: number | null; active: boolean; hasOlder: boolean; readingOlder: boolean;
  onOlder: () => void; onLatest: () => void;
}
export function ServiceLogToolbar({ form, set, counts, matchedCount, matchIndex, matchCount, onMatch, findRef, findButtonRef, previous, busy, selected, onCopy, onCopySelection, onClear, onExport, onReload, onFollow, target, logSize, onPurge, count, loadedSize, start, end, historical, updatedAt, active, hasOlder, readingOlder, onOlder, onLatest }: Props) {
  // 确认框的开合状态放在工具栏：日志面板本身已有 7 个 useState/useEffect，
  // 而门禁上限是 8。工具栏此前零状态，放这里不挤占面板余量。
  const [purgeOpen, setPurgeOpen] = useState(false);
  const filterActive = form.level !== "all" || !!form.keyword.trim();
  // 原先这条信息在日志底栏（独立 27px）：只在鼠标停上来时才需要读到「几行、多大、新不新」，
  // 却一直占着一整行。并进工具行右侧的小字，完整语义进 title。
  const freshness = historical ? "回看历史片段" : previous ? "上次运行 · 不跟随" : !active ? "本次运行已结束" : updatedAt ? `最新输出 ${Math.max(0, Math.floor((Date.now() - updatedAt) / 1000))} 秒前` : "等待输出";
  const closeFind = () => {
    set({ query: "", findOpen: false });
    requestAnimationFrame(() => findButtonRef.current?.focus());
  };
  return <>
    <div className="sc-log-toolbar">
      <div className="sc-log-levels" aria-label="日志级别">{([['all', '全部'], ['warn', '警告'], ['error', '错误']] as const).map(([level, label]) => <button type="button" key={level} aria-pressed={form.level === level} onClick={() => set({ level, scrollTop: 0 })}>{label}<span>{counts[level]}</span></button>)}</div>
      <button type="button" className="sc-log-button sc-log-filter-toggle" aria-pressed={filterActive} aria-expanded={form.filterOpen} onClick={() => set({ filterOpen: !form.filterOpen })}><Icon name="sliders" size={16} />{filterActive ? "过滤中" : "过滤"}{form.keyword && <i className="sc-log-filter-dot" aria-hidden="true" />}</button>
      <span className="sc-log-spacer" />
      <span className="sc-log-meta" title={`已加载 ${count} 行；缓存最多 4000 行/约 8MiB 文本。当前读取字节范围 ${start}–${end}。${freshness}`}>{count} 行 · {formatBytes(loadedSize)}</span>
      {hasOlder && <button type="button" className="sc-log-icon" aria-label="更早的日志" title="更早" aria-busy={readingOlder || undefined} disabled={readingOlder} onClick={onOlder}>{readingOlder ? <BusyIndicator size={16} /> : <Icon name="arrowUp" size={16} />}</button>}
      {historical && <button type="button" className="sc-log-icon" aria-label="回到最新" title="回到最新" onClick={onLatest}><Icon name="stepInto" size={16} /></button>}
      <button ref={findButtonRef} type="button" className="sc-log-button" aria-expanded={form.findOpen} title="查找日志（Ctrl+F）" onClick={() => { set({ findOpen: !form.findOpen }); if (!form.findOpen) requestAnimationFrame(() => findRef.current?.focus()); }}><Icon name="search" size={16} />查找</button>
      <button type="button" className="sc-log-button" aria-pressed={form.follow} disabled={previous} onClick={onFollow}><Icon name="stepInto" size={16} />{form.follow ? '跟随最新' : '已暂停'}</button>
      <button type="button" className="sc-log-button sc-log-wrap-toggle" aria-pressed={form.wrap} onClick={() => set({ wrap: !form.wrap })}><Icon name="log" size={16} />换行</button>
      <Menu portal width="w-80" trigger={(open, toggle) => <button className="sc-log-icon" type="button" aria-label="更多日志操作" aria-expanded={open} aria-haspopup="menu" onClick={toggle}><Icon name="more" size={16} /></button>}>
        {close => <>
          <div className="sc-log-compact-actions"><MenuItem icon="sliders" label={form.filterOpen ? "收起内容过滤" : "过滤日志内容"} onClick={() => { close(); set({ filterOpen: !form.filterOpen }); }} /><MenuItem icon="log" label={form.wrap ? "关闭自动换行" : "开启自动换行"} onClick={() => { close(); set({ wrap: !form.wrap }); }} /></div>
          <MenuItem icon="copy" label={`复制已加载匹配日志 · ${matchedCount} 行`} disabled={!!busy || !matchedCount} onClick={() => { close(); onCopy(); }} />
          <MenuItem icon="copy" label="复制日志选区" disabled={!!busy || !selected} onClick={() => { close(); onCopySelection(); }} />
          <MenuItem icon="upload" label="导出已加载匹配日志…" hint="当前筛选范围" disabled={!!busy || !matchedCount} onClick={() => { close(); onExport(false); }} />
          <MenuItem icon="upload" label="导出完整日志文件…" hint={previous ? '上次运行' : '本次运行快照'} disabled={!!busy} onClick={() => { close(); onExport(true); }} />
          <div className="sc-log-menu-divider" />
          <MenuItem icon="trash" label="清屏 · 磁盘文件保留" disabled={!!busy || previous} onClick={() => { close(); onClear(); }} />
          <MenuItem icon="trash" label="清除日志文件…" hint={logSize > 0 ? "含磁盘内容" : "已是空的"} disabled={!!busy || previous} onClick={() => { close(); setPurgeOpen(true); }} />
          <MenuItem icon="refresh" label="重新读取当前日志" disabled={!!busy} onClick={() => { close(); onReload(); }} />
          <div className="sc-log-menu-divider" />
          <MenuItem label="增大字号" hint={`${form.fontSize}px`} disabled={form.fontSize >= 18} onClick={() => { close(); set({ fontSize: form.fontSize + 1 }); }} />
          <MenuItem label="减小字号" hint={`${form.fontSize}px`} disabled={form.fontSize <= 11} onClick={() => { close(); set({ fontSize: form.fontSize - 1 }); }} />
        </>}
      </Menu>
    </div>
    {form.filterOpen && <div className="sc-log-filter-row"><Icon name="sliders" size={16} /><input aria-label="过滤日志内容" placeholder="只显示包含此内容的日志" value={form.keyword} onChange={event => set({ keyword: event.target.value, scrollTop: 0 })} /><span>过滤会隐藏其他行</span><button type="button" className="sc-log-button" onClick={() => set({ level: 'all', keyword: '' })}>清除过滤</button></div>}
    {form.findOpen && <div className="sc-log-find-row"><Icon name="search" size={16} /><input ref={findRef} aria-label="查找日志内容" placeholder="查找，不隐藏上下文" value={form.query} onChange={event => set({ query: event.target.value, follow: false })} /><span className="sc-log-find-count">{!form.query.trim() ? '输入关键字' : matchCount ? `${matchIndex + 1} / ${matchCount} 行` : '无匹配'}</span><button type="button" className="sc-log-icon" aria-label="上一个匹配" disabled={!matchCount} onClick={() => onMatch(-1)}><Icon name="arrowUp" size={16} /></button><button type="button" className="sc-log-icon" aria-label="下一个匹配" disabled={!matchCount} onClick={() => onMatch(1)}><Icon name="stepInto" size={16} /></button><button type="button" className="sc-log-icon" aria-label="关闭查找" onClick={closeFind}><Icon name="close" size={16} /></button></div>}
    <ServiceLogPurgeDialog open={purgeOpen} target={target} size={logSize} onCancel={() => setPurgeOpen(false)} onConfirm={archive => { setPurgeOpen(false); onPurge(archive); }} />
  </>;
}
