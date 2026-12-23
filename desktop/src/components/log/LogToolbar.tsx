import { useEffect, useId, useState, type ReactNode, type RefObject } from "react";
import { Icon } from "../ui/icon";
import { FreshnessBadge } from "../ui/FreshnessBadge";
import { LogSourcePicker } from "./LogSourcePicker";
import { returnFromLogs, toolReturnLabel, useToolReturn } from "../../lib/toolReturn";
import {
  TIME_RANGES,
  type RangeKey,
  type SourceInfo,
} from "../../lib/ncLog";

interface FollowControls {
  running: boolean;
  paused: boolean;
  status: string;
  canJump: boolean;
  toggle: () => void;
  jump: () => void;
}

/**
 * 日志页顶部：模式、结论、过滤条一次收口。
 *
 * 模式切换原先独占一条、筛选摘要又独占一条，正文只剩两行。现在把这两条
 * 并进工具行：摘要与来源配置告警做成带 title 的紧凑徽标，检索条收进按
 * 「全文检索」展开的浮层（切到检索模式时自动展开）。
 */
export function LogToolbar({
  advanced,
  onToggleAdvanced,
  sources,
  loggers,
  range,
  onlyProblems,
  slowMs,
  busy,
  summary,
  updatedAt,
  error,
  searchMode = false,
  searchActive = false,
  searchHint = "",
  sourceNotice = null,
  inputRef,
  onMode,
  onToggleLogger,
  onClearLoggers,
  onRange,
  onOnlyProblems,
  onSlowMs,
  onRefresh,
  follow,
  children,
  onClose,
}: {
  advanced: boolean;
  onToggleAdvanced: () => void;
  sources: SourceInfo | undefined;
  loggers: string[];
  range: RangeKey;
  onlyProblems: boolean;
  slowMs: number;
  busy: boolean;
  summary: string;
  /** 上次成功读取的时间；null = 还没读到过。 */
  updatedAt: number | null;
  error: boolean;
  searchMode?: boolean;
  /** 检索已提交过：即使退回归因模式也保持检索条可见。 */
  searchActive?: boolean;
  searchHint?: string;
  sourceNotice?: string | null;
  inputRef?: RefObject<HTMLInputElement>;
  onMode: (search: boolean) => void;
  onToggleLogger: (name: string) => void;
  onClearLoggers: () => void;
  onRange: (range: RangeKey) => void;
  onOnlyProblems: (value: boolean) => void;
  onSlowMs: (ms: number) => void;
  onRefresh: () => void;
  follow?: FollowControls;
  /** 检索条：放进浮层，不常驻占一行。 */
  children?: ReactNode;
  onClose?: () => void;
}) {
  const groups = sources?.loggers ?? [];
  const advancedId = useId();
  const searchId = useId();
  const [searchOpen, setSearchOpen] = useState(searchActive);
  const flow = useToolReturn();
  const rangeLabel = TIME_RANGES.find(r => r.key === range)?.label ?? "";
  const filterHint = [loggers.length ? `${loggers.length} 个来源` : "", !onlyProblems ? "含普通记录" : "", slowMs !== 1000 ? `慢 SQL ≥ ${slowMs}ms` : ""].filter(Boolean).join(" · ");
  const scopeText = searchMode
    ? `检索范围：${rangeLabel} · ${loggers.length ? loggers.join("、") : "全部来源"}`
    : `当前筛选：${rangeLabel} · ${loggers.length ? loggers.join("、") : "全部来源"} · ${onlyProblems ? "仅问题与慢 SQL" : "包含普通记录"} · 慢 SQL ≥ ${slowMs}ms`;
  const shortScope = searchMode
    ? "按原文匹配"
    : `${rangeLabel} · ${loggers.length ? `${loggers.length} 个来源` : "全部来源"}${onlyProblems ? " · 仅问题" : ""}`;

  useEffect(() => {
    // 退出检索态（清空或切回「问题归因」）时一并收起，不留一个空检索条常驻。
    setSearchOpen(searchActive);
    if (!searchActive) return;
    const timer = window.setTimeout(() => inputRef?.current?.focus?.(), 0);
    return () => window.clearTimeout(timer);
  }, [searchActive, inputRef]);

  return (
    <div className="lg-head-wrap">
      <div className="lg-head">
        <button type="button" className="lg-icon-btn" title={`返回${toolReturnLabel(flow.logs)}`} aria-label={`返回${toolReturnLabel(flow.logs)}`} onClick={returnFromLogs}>
          <Icon name="arrowLeft" size={16} />
        </button>
        <div className="ux-segment lg-mode" role="group" aria-label="日志排查方式">
          <button type="button" aria-pressed={!searchMode} title="按问题规则与慢 SQL 阈值归因 · 可追踪同一 callid" onClick={() => onMode(false)}>问题归因</button>
          <button type="button" aria-pressed={searchMode} title="按原文匹配 · 时间与来源有效 · 不受“仅问题”限制" onClick={() => onMode(true)}>全文检索</button>
        </div>
        <h1>日志排查</h1>
        <span className="lg-filter-chip" title={scopeText}>{shortScope}</span>
        <span className="lg-sub" title={`${summary}\n${scopeText}`}>{summary}</span>
        <FreshnessBadge
          state={busy ? "loading" : error ? "error" : "live"}
          at={updatedAt}
          label={searchMode ? "检索结果" : "日志"}
          staleAfterMs={120_000}
          onRefresh={onRefresh}
        />
        {sourceNotice && (
          <button type="button" className="lg-note" title={sourceNotice} aria-label="日志来源配置提示">
            <Icon name="alert" size={16} />
            <span className="lg-sr-only">{sourceNotice}</span>
          </button>
        )}
        <span className="lg-sp" />
        <label className="lg-field">
          <span>时间</span>
          <select value={range} onChange={(e) => onRange(e.target.value as RangeKey)}>
            {TIME_RANGES.map((r) => (
              <option key={r.key} value={r.key}>
                {r.label}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="lg-btn" aria-expanded={advanced} aria-controls={advancedId}
          onClick={onToggleAdvanced} title={filterHint || "来源、慢 SQL 阈值与原始记录"}>
          <Icon name="filter" size={16} aria-hidden="true" />高级筛选{filterHint && <span> · 已设置</span>}<Icon name="chevronDown" size={16} />
        </button>
        <button type="button" className="lg-btn lg-search-toggle" aria-expanded={searchOpen} aria-controls={searchId}
          aria-label="展开或收起检索条件" title={searchHint || "展开检索条件"}
          onClick={() => setSearchOpen((value) => !value)}>
          <Icon name="search" size={16} />
        </button>
        {follow && !searchMode && (
          <div className="lg-follow-controls" role="group" aria-label="日志跟随控制">
            <button type="button" className="lg-btn" aria-pressed={follow.running}
              title={follow.paused ? "离开日志页后已暂停" : "增量读取当前筛选下的日志"} onClick={follow.toggle}>
              <Icon name={follow.running ? "pause" : "play"} size={16} aria-hidden="true" />
              {follow.running ? "暂停跟随" : "跟随最新"}
            </button>
            {follow.running && (
              <button type="button" className="lg-btn" title="回到最新日志" aria-label="回到最新日志"
                disabled={!follow.canJump} onClick={follow.jump}>
                <Icon name="arrowUp" size={16} aria-hidden="true" />
              </button>
            )}
            <span className="lg-follow-status" role="status" aria-atomic="true" title={follow.status}>{follow.status}</span>
          </div>
        )}
        <button type="button" className="lg-btn" onClick={onRefresh} disabled={busy}>
          <Icon name="refresh" size={16} className={busy ? "lg-spin" : undefined} />
          {searchMode ? "重新检索" : "刷新"}
        </button>
        {onClose && <button type="button" className="lg-btn" aria-label="关闭日志排查" title="关闭日志排查" onClick={onClose}><Icon name="close" size={16}/></button>}
      </div>

      <div id={searchId} className="lg-search-pop" hidden={!searchOpen}>
        {children}
      </div>

      <div id={advancedId} hidden={!advanced}>
      <div className="lg-head">
        <label className="lg-field" title="warningsql 里 NC 自己登记的耗时超过这个值才算慢 SQL">
          <span>慢 SQL ≥</span>
          <input
            type="number"
            min={0}
            step={100}
            value={slowMs}
            onChange={(e) => onSlowMs(Math.max(0, Number(e.target.value) || 0))}
          />
          <span className="lg-unit">ms</span>
        </label>
        <label className="lg-check" title="只显示归因命中的记录（含慢 SQL），过滤掉普通信息">
          <input
            type="checkbox"
            checked={onlyProblems}
            onChange={(e) => onOnlyProblems(e.target.checked)}
          />
          <span>仅问题与慢 SQL</span>
        </label>
      </div>

      <LogSourcePicker groups={groups} loggers={loggers} onToggle={onToggleLogger} onClear={onClearLoggers} />
      </div>
    </div>
  );
}
