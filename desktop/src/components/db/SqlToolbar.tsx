import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "../ui/icon";
import { ConnPicker } from "./ConnPicker";
import { ContextMenu, type ContextMenuItem } from "../workspace/ContextMenu";
import { switchConn } from "../../lib/dbActions";
import { isRunning, useConnOf, useConnRt, type SqlTab } from "../../lib/dbStore";
import { useDbReadOnly } from "../../lib/dbReadOnly";
import { useActiveOperation } from "../../lib/operations";
import { TransactionMenu, TxBar, useDbTransaction } from "./TxBar";
import { DbContextBar } from "./DbContextBar";
import { setSqlFormatPrefs, useSqlFormatPrefs, type SqlLayout } from "../../lib/sqlFormatPrefs";
import { toast } from "../ui/toast";
import type { SqlExecutionScope, SqlFormatScope, SqlRunMode, RunStmt } from "./SqlEditor";
import { statementBrief, statementTitle } from "../../lib/sqlStatementTitle";
import type { SqlConsoleFocus } from "../../hooks/useSqlConsoleSplit";

/** 下拉大纲一次最多列这么多条；再多翻找不如回编辑器搜索。 */
const MAX_OUTLINE_ITEMS = 80;

/** 连接上下文与执行工具条共用事务切换锁，切换模式时不能换库。 */
export function SqlToolbar({ tab, scope, scriptCount, reviewTarget, onReviewTarget, outline, onOutlinePick, onRun, onStop, onExplain, onFormat, onExport, onValueSearch, onScriptReplay, onScriptSettings, historyOpen, onHistory, snipsOpen, onSnips, memoryOpen, onMemory, sessionsOpen, onSessions, focusMode = "split", onFocusChange }: {
  tab: SqlTab;
  scope: SqlExecutionScope | null;
  scriptCount?: number;
  /** 复查目标收进工具条胶囊；目标与当前连接/schema 不符时高亮。 */
  reviewTarget?: { label: string; mismatch: boolean };
  onReviewTarget?: () => void;
  /** 多语句大纲收进下拉，不再单独占一条 26px 横条。 */
  outline?: RunStmt[];
  onOutlinePick?: (line: number) => void;
  focusMode?: SqlConsoleFocus;
  onFocusChange?: (mode: SqlConsoleFocus) => void;
  onRun: (mode: SqlRunMode, collectStats?: boolean) => void;
  onStop: () => void;
  onExplain: () => void;
  onFormat: (scope?: SqlFormatScope) => void;
  /** 把光标处语句的结果导成 insert 脚本。 */
  onExport: () => void;
  /** 全库按值反查（只读）。 */
  onValueSearch: () => void;
  /** 选一个 .sql 文件逐条回放（现场迁移脚本）。 */
  onScriptReplay: () => void;
  /** 脚本执行设置：出错怎么办、什么时候提交（执行前也能改）。 */
  onScriptSettings?: () => void;
  historyOpen: boolean;
  onHistory: () => void;
  /** 片段抽屉是否打开（按钮高亮用）。 */
  snipsOpen: boolean;
  onSnips: () => void;
  memoryOpen?: boolean;
  onMemory?: () => void;
  /** 会话与锁抽屉是否打开（按钮高亮用）。 */
  sessionsOpen: boolean;
  onSessions: () => void;
}) {
  const formatPrefs = useSqlFormatPrefs();
  const chooseLayout = (layout: SqlLayout) => {
    if (!setSqlFormatPrefs({ layout })) toast("排版方式在本次会话已生效，但未保存到本机，请在设置中重试。", "warning");
  };
  const conn = useConnOf(tab.connId);
  const rt = useConnRt(tab.connId);
  const readonly=useDbReadOnly(tab.connId);
  const execution = useActiveOperation('db.sql:' + tab.id);
  const explain = useActiveOperation('db.explain:' + tab.id);
  const operation = execution ?? explain;
  /**
   * 「这个标签正在执行」的唯一定义，两个按钮共用。
   *
   * 一定要并上 `operation`：任务在点执行的那一刻就登记了（先于任何 IO），而标签上的
   * `run` 要落到 store 才算数。只看 `run`，在它落地之前那一段——建连接、等口令、
   * 申请独立会话——就会出现 **「执行」已经灰了、「停止」还是灰的**：用户以为整段执行
   * 都停不下来（v0.4.0 现场反馈就是这个窗口；那一版 `running` 更晚，在 `ensureConnected`
   * 与 `setTxNotice` 之后才置真，窗口长达整个连接过程）。
   */
  const running = isRunning(tab) || !!operation;
  const stopping = operation?.state === "cancelling";
  const transaction = useDbTransaction({connId:tab.connId, tabId:tab.id, slot:tab.slot, tx:tab.tx, notice:tab.txNotice,
    blocked:running, readOnly:readonly});
  const locked = !!transaction.active || transaction.lost;
  const [menu, setMenu] = useState<{ x: number; y: number; anchorTop: number; items: ContextMenuItem[] } | null>(null);
  const scopeId = useId();
  const moreAnchor = useRef<HTMLButtonElement>(null);
  const modifier = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
  const currentScope = scope?.tabId === tab.id ? scope : null;
  const statements = currentScope?.statements ?? [];
  const runLabel = currentScope?.selected ? "执行选中 SQL" : "执行当前语句";
  const first = statements[0], last = statements[statements.length - 1];
  const cursorTarget = currentScope?.current ?? (currentScope?.selected ? undefined : first);
  const cursorRange = cursorTarget ? cursorTarget.endLine && cursorTarget.endLine !== cursorTarget.startLine
    ? `第 ${cursorTarget.startLine}–${cursorTarget.endLine} 行` : `第 ${cursorTarget.startLine} 行` : undefined;
  const range = first && last?.endLine !== undefined
    ? `${first.startLine === last.endLine ? `第 ${first.startLine} 行` : `第 ${first.startLine}–${last.endLine} 行`}`
    : statements.length ? `第 ${first.startLine} 行`
    : !currentScope ? "正在读取执行范围…" : currentScope.selected ? "选中内容没有可执行 SQL" : "光标处没有可执行 SQL";
  const disabledReason = !conn ? "请先选择数据库连接" : transaction.lost ? "事务结果待核对，请先核对当前会话"
    : transaction.active ? "正在处理事务，等待数据库确认" : null;
  useEffect(() => { setMenu(null); }, [tab.id]);

  const popup = (el: HTMLElement, items: ContextMenuItem[]) => {
    const r = el.getBoundingClientRect();
    setMenu({ x: r.left, y: r.bottom + 4, anchorTop: r.top - 4, items });
  };

  const executionBlocked = !conn || locked || running;
  const historyItem: ContextMenuItem = { label: historyOpen ? "收起执行历史" : "执行历史", icon: "history", disabled: !tab.connId, onSelect: onHistory };
  const snippetsItem: ContextMenuItem = { label: snipsOpen ? "收起 SQL 片段" : "SQL 片段", icon: "sqlSnippet", disabled: !tab.connId, onSelect: onSnips };
  const planItem: ContextMenuItem = { label: "执行计划（不真正执行）", icon: "queryPlan", disabled: executionBlocked || !statements.length, onSelect: onExplain };
  const toolItems: ContextMenuItem[] = [
    ...(onMemory ? [{ label: memoryOpen ? "收起补全记忆" : "补全记忆", icon: "history" as const, disabled: !tab.connId, onSelect: onMemory }] : []),
    planItem, historyItem, snippetsItem,
    { label: "回放 .sql 文件", icon: "upload", disabled: executionBlocked, onSelect: onScriptReplay },
    ...(onScriptSettings ? [{ label: "脚本执行设置", icon: "settings" as const, hint: "出错时 · 提交", onSelect: onScriptSettings }] : []),
    { label: "导出 INSERT（光标处查询）", icon: "download", disabled: executionBlocked || !statements.length, onSelect: onExport },
    { label: "按值反查（只读）", icon: "search", disabled: executionBlocked, onSelect: onValueSearch },
    { label: sessionsOpen ? "收起会话与锁" : "会话与锁", icon: "lock", separator: true, disabled: !tab.connId, onSelect: onSessions },
  ];
  const outlineItems: ContextMenuItem[] = (outline ?? []).slice(0, MAX_OUTLINE_ITEMS).map((stmt, index) => ({
    label: `${index + 1}. ${(statementTitle(stmt.text) ?? statementBrief(stmt.text)) || "（空语句）"}`,
    hint: `第 ${stmt.startLine} 行`,
    onSelect: () => onOutlinePick?.(stmt.startLine),
  }));
  if (outline && outline.length > MAX_OUTLINE_ITEMS) outlineItems.push({
    label: `还有 ${outline.length - MAX_OUTLINE_ITEMS} 条 · 到编辑器里查找`,
    disabled: true, onSelect: () => {},
  });
  const formatItems: ContextMenuItem[] = [
    { label: currentScope?.selected ? "格式化选中 SQL" : "格式化整个编辑器", icon: "sqlFormat", onSelect: () => onFormat("auto") },
    { label: "仅格式化当前语句", icon: "code", onSelect: () => onFormat("current") },
    { label: "格式化整个脚本", icon: "terminal", onSelect: () => onFormat("script") },
    { label: "排版：阅读优先", separator: true, hint: formatPrefs.layout === "reading" ? "当前" : undefined,
      onSelect: () => chooseLayout("reading") },
    { label: "排版：结构展开", hint: formatPrefs.layout === "expanded" ? "当前" : undefined,
      onSelect: () => chooseLayout("expanded") },
  ];
  const moreItems: ContextMenuItem[] = [
    ...toolItems,
    { label: "格式化选项", icon: "sqlFormat", separator: true, onSelect: () => { if (moreAnchor.current) popup(moreAnchor.current, formatItems); } },
    ...(outline?.length ? [{ label: "语句导航（" + outline.length + " 条）", icon: "panel" as const, onSelect: () => { if (moreAnchor.current) popup(moreAnchor.current, outlineItems); } }] : []),
  ];
  return <>
    <div className="dbx-command-header dbx-execution-bar" role="toolbar" aria-label="SQL 工具栏">
      <div className="dbx-sqlbar dbx-execution-primary">
        <div className="dbx-run-controls">
          <div className="dbx-runsplit">
            <button type="button" className="dbx-btn pri dbx-run-action" disabled={executionBlocked || !statements.length}
              aria-describedby={scopeId} onClick={() => onRun("auto")}
              title={`${runLabel} · ${range} · ${modifier}+Enter${disabledReason ? ` · ${disabledReason}` : ""}`}>
              <Icon name="play" size={16} />
              <span>{runLabel}</span>
            </button>
            <button type="button" className="dbx-btn pri dbx-run-menu" disabled={executionBlocked} aria-label="更多执行方式" title="更多执行方式" aria-haspopup="menu"
              onClick={event => popup(event.currentTarget, [
                { label: "执行当前语句", icon: "play", hint: [cursorRange, `${modifier}+Shift+Enter`].filter(Boolean).join(" · "), disabled: !cursorTarget, onSelect: () => onRun("current") },
                { label: "执行整个脚本", icon: "terminal", hint: scriptCount ? `${scriptCount} 条语句 · Alt+X` : "Alt+X", disabled: scriptCount === 0, onSelect: () => onRun("script") },
                { label: "执行当前语句并采集统计", icon: "activity", hint: cursorRange, disabled: !cursorTarget, onSelect: () => onRun("current", true) },
              ])}><Icon name="chevronDown" size={16} /></button>
          </div>
          <span className="dbx-stop-slot">{running && <button type="button" className="dbx-btn ghost dbx-stop-action" data-running
            disabled={!running || stopping || (rt.caps ? !rt.caps.cancel : false)} onClick={onStop}
            aria-label={stopping ? "等待数据库停止确认" : "停止"} aria-busy={stopping}
            title={stopping ? "正在等待数据库停止确认" : rt.caps && !rt.caps.cancel ? "当前连接不支持中断语句" : "停止当前执行，等待数据库确认"}>
            <Icon name="stop" size={16} /><span>{stopping ? "确认中" : "停止"}</span>
          </button>}</span>
        </div>
        <span id={scopeId} className="dbx-scope" aria-live="polite">{range}{disabledReason && <span className="dbx-run-reason"> · {disabledReason}</span>}</span>
      </div>
      <div className="dbx-execution-aux">
        <button type="button" className="dbx-btn ghost dbx-tool-label" aria-label="格式化 SQL" title={`格式化${currentScope?.selected ? "选中 SQL" : "整个编辑器"} · ${formatPrefs.layout === "reading" ? "阅读优先" : "结构展开"} · ${modifier}+Shift+F`} onClick={() => onFormat()}><Icon name="sqlFormat" size={16} />格式化</button>
        <button ref={moreAnchor} type="button" className="dbx-btn ghost dbx-tool-label" aria-label="更多数据库操作" title="SQL 工具"
          aria-haspopup="menu" data-on={historyOpen || snipsOpen || memoryOpen || sessionsOpen || undefined}
          onClick={event => popup(event.currentTarget, moreItems)}>更多<Icon name="more" size={16} /></button>
      </div>
      <DbContextBar compact connId={tab.connId} independent={!!tab.slot} transactionMode={transaction.mode}
        sessionControl={<TransactionMenu key={tab.id} compact transaction={transaction} />}
        connectionControl={<ConnPicker connId={tab.connId} compact disabled={!!transaction.active || running} onPick={id => void switchConn(tab.id, id)} />} />
      {onFocusChange && <div className="dbx-layout-menu">
        <button type="button" className="dbx-btn ghost" aria-label="SQL 工作区布局" title={`当前布局：${focusMode === "split" ? "分屏" : focusMode === "editor" ? "专注编辑器" : "专注结果"}`} aria-haspopup="menu" onClick={event => popup(event.currentTarget, [
          { label: "专注编辑器", checked: focusMode === "editor", onSelect: () => onFocusChange("editor") },
          { label: "还原布局", hint: "编辑与结果分屏", checked: focusMode === "split", onSelect: () => onFocusChange("split") },
          { label: "专注结果", checked: focusMode === "results", onSelect: () => onFocusChange("results") },
        ])}>布局<Icon name="chevronDown" size={16} /></button>
      </div>}
      {reviewTarget && <div className="dbx-inline-chips">
        {reviewTarget && <button type="button" className="dbx-inline-chip" data-tone={reviewTarget.mismatch ? "warn" : undefined}
          title={reviewTarget.mismatch ? `复查目标与当前连接不匹配：${reviewTarget.label} · 点击核对` : `复查目标：${reviewTarget.label} · 点击更换`}
          onClick={() => onReviewTarget?.()}><Icon name="querySource" size={16} /><span className="dbx-inline-chip-label">复查目标 · {reviewTarget.label}</span></button>}
      </div>}

    </div>
    {menu && <ContextMenu key={menu.items[0]?.label} x={menu.x} y={menu.y} anchorTop={menu.anchorTop} items={menu.items} onClose={() => setMenu(null)} />}
    <TxBar transaction={transaction} actions />
  </>;
}
