import { memo, useEffect, useRef, useState, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Icon } from "../ui/icon";
import { DockRegion, useWorkbenchDock } from "../workspace/WorkbenchDock";
import { newConsole, requestActivateTab, requestCloseTab, requestRestoreClosedTab } from "../../lib/dbActions";
import { pendingForTab, useEditRevision } from "../../lib/dbDirtyEdits";
import {
  clearRecentlyClosed, connOf, getDb, moveDbTab,
  useDbConns, useDbSelector, type TableTab,
} from "../../lib/dbStore";
import { useDbTabRename } from "../../hooks/useDbTabRename";
import { objectSpec, tableSpec } from "../../lib/iconTone";
import { getKeymap, isReopenTabKey } from "../../lib/keymap";
import { isImeComposing } from "../../lib/utils";
import { useViewActive } from "../../lib/viewActivity";
import { ENV_LABEL } from "../../lib/dbApi";
import { dbPanelId, dbTabId, dbTabLabel } from "../../lib/dbPendingSessions";
import { DbAllTabsMenu, DbClosedTabsMenu } from "./DbTabMenus";
import { DbTabRenameField } from "./DbTabRenameField";
import { SelectionIndicator } from "../ui/SelectionIndicator";
import { useTabReflow } from "../../hooks/useTabReflow";

const TableTabGlyph = memo(function TableTabGlyph({ tab }: { tab: TableTab }) {
  const tables = useDbSelector(({ rt }) => {
    const conn = rt[tab.connId];
    const schema = conn?.currentSchema ?? conn?.info?.schema;
    // 同一连接下切换过 Schema 时，缓存里可能是另一个同名对象。
    if (tab.otype || (tab.schema && schema && tab.schema.toUpperCase() !== schema.toUpperCase())) return undefined;
    return conn?.tables;
  });
  const name = tab.table.toUpperCase();
  const kind = tables?.find(table => table.name.toUpperCase() === name)?.kind ?? "TABLE";
  const { icon, tone } = tab.otype ? objectSpec(tab.otype) : tableSpec(kind);
  return <Icon name={icon} tone={tone} size={16} aria-hidden="true" />;
});

/**
 * 数据库的文档标签（SQL 控制台 / 表页），停靠在**文档面自己的标签条**（`doctabs`）里。
 *
 * 以前它停进文件标签条的同一条 flex 行，于是数据库页里「查询 1 / 数据字典」和一堆
 * `.java` 标签并列，看着像两套文档混在一起。现在文档面和代码面互斥显示，数据库标签
 * 只可能出现在数据库页。选中统一深青，环境使用文字；中键关闭；「+」新开控制台。
 *
 * 标签一多会被裁掉，所以标签本体放进 `.wb-tabs-scroll`，右侧的「所有标签 / 最近关闭」
 * 两个入口始终留在可操作区。拖拽排序插到目标前，拖到空白或「+」则落到末尾。
 */
export function DbDocTabs() {
  // 标签栏要标签清单、活动标签和连接名（connOf 读的就是订阅的这份）；连接运行态变化不重画
  useDbConns();
  const db = { tabs: useDbSelector((s) => s.tabs), active: useDbSelector((s) => s.active) };
  const dock = useWorkbenchDock();
  const docOpen = dock?.documentOpen ?? true;
  const viewActive = useViewActive();
  // 有未写回改动时标签上加圆点；登记表变了要重画这一条
  const editRevision = useEditRevision();
  const refs = useRef(new Map<string, HTMLElement>());
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const focusTab = (id: string) => requestAnimationFrame(() => refs.current.get(id)?.focus());
  const { editing, inputRef: renameInput, begin: beginRename, setDraft, commit: commitRename, cancel: cancelRename } = useDbTabRename(focusTab);
  const signature = db.tabs.map(tab => tab.id).join("|");
  useTabReflow(scrollRef, `${signature}:${!!dock?.hosts.doctabs}`);
  const showDoc = useRef(dock?.showDocument);
  showDoc.current = dock?.showDocument;
  const dragFrom = useRef<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const rovingIndex = Math.max(0, db.tabs.findIndex((t) => t.id === db.active));
  const show = (id: string) => {
    // 当前标签还有没写回的改动时先问一句；取消则留在原标签
    void requestActivateTab(id);
    dock?.showDocument();
  };
  useEffect(() => {
    const el = refs.current.get(db.active ?? "");
    const strip = scrollRef.current;
    if (!el || !strip) return;
    const left = el.offsetLeft, right = left + el.offsetWidth;
    if (left < strip.scrollLeft) strip.scrollLeft = Math.max(0, left - 8);
    else if (right > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = right - strip.clientWidth + 8;
  }, [db.active, db.tabs.length]);

  // 文件页的 Ctrl+Shift+T 只管文件标签（且文档面显示时直接跳过）。数据库页要自己接管
  // 同一个恢复键，否则关掉 SQL 草稿后按恢复键毫无反应。只在「文档面 + 本页活动」时挂。
  useEffect(() => {
    if (!dock?.documentOpen || !viewActive) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isImeComposing(e) || !isReopenTabKey(e, getKeymap())) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"], dialog[open]')) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target?.isContentEditable) return;
      e.preventDefault();
      e.stopPropagation();
      void Promise.resolve(requestRestoreClosedTab()).then((id) => { if (id) showDoc.current?.(); });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [dock?.documentOpen, viewActive]);

  const close = async (id: string) => {
    const ownedFocus = refs.current.get(id)?.contains(document.activeElement);
    await requestCloseTab(id);
    if (ownedFocus) requestAnimationFrame(() => {
      if (!getDb().tabs.some((t) => t.id === id)) refs.current.get(getDb().active ?? "")?.focus();
    });
  };
  const onKey = (e: ReactKeyboardEvent<HTMLButtonElement>, i: number, id: string) => {
    // 关闭按钮有自己的 Enter/Space，不能冒泡成激活标签。
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); show(id); return; }
    if (e.key === "Delete") { e.preventDefault(); void close(id); return; }
    const last = db.tabs.length - 1;
    const next = e.key === "Home" ? 0 : e.key === "End" ? last : e.key === "ArrowRight" ? (i + 1) % db.tabs.length : e.key === "ArrowLeft" ? (i + last) % db.tabs.length : -1;
    if (next < 0) return;
    e.preventDefault();
    const target = db.tabs[next];
    show(target.id);
    refs.current.get(target.id)?.focus();
  };

  const endDrag = () => { dragFrom.current = null; setDropTarget(null); };
  const startDrag = (e: ReactDragEvent<HTMLElement>, id: string) => {
    dragFrom.current = id;
    const dt = e.dataTransfer;
    if (dt) {
      dt.effectAllowed = "move";
      // 某些 WebView 里不设数据的话拖拽不会启动
      dt.setData("text/plain", id);
    }
  };
  const overTab = (e: ReactDragEvent<HTMLElement>, id: string) => {
    if (!dragFrom.current || dragFrom.current === id) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    if (dropTarget !== id) setDropTarget(id);
  };
  const dropOnTab = (e: ReactDragEvent<HTMLElement>, id: string) => {
    if (!dragFrom.current) return;
    e.preventDefault();
    e.stopPropagation(); // 根节点把空白落点当「末尾」，不能重复排一次
    const from = dragFrom.current;
    endDrag();
    if (from !== id) moveDbTab(from, id);
  };
  const dropAtEnd = (e: ReactDragEvent<HTMLDivElement>) => {
    if (!dragFrom.current) return;
    e.preventDefault();
    const from = dragFrom.current;
    endDrag();
    moveDbTab(from, null);
  };

  return (
    <DockRegion region="doctabs">
      <div
        className="wb-tabs dbx-doctabs"
        role="tablist"
        onDragOver={(e) => { if (dragFrom.current) e.preventDefault(); }}
        onDrop={dropAtEnd}
      >
        <div className="wb-tabs-scroll" ref={scrollRef}>
          <SelectionIndicator container={scrollRef} value={`${db.active}:${docOpen}:${signature}`} revision={editRevision} selector='.dbx-doctab[data-active]' variant="tab" />
          {db.tabs.map((t, i) => {
            const c = connOf(t.connId);
            const label = dbTabLabel(t);
            const dirty = pendingForTab(t.id);
            const sameName = t.kind === "table" && db.tabs.some((other) => other.id !== t.id && other.kind === "table" && other.table.toUpperCase() === t.table.toUpperCase());
            const shortConn = c && c.name.length > 12 ? `${c.name.slice(0, 11)}…` : c?.name;
            const icon = t.kind === "sql" ? "terminal" : t.kind === "dict" ? "clipboard" : "layers";
            const on = docOpen && db.active === t.id;
            const renamingThis = editing?.id === t.id;
            const tip = t.kind === "compare" ? `${label} · A ${t.before.source} → B ${t.after.source}` : c ? `${label} · ${c.name} · ${ENV_LABEL[c.env]}（${c.user}）` : label;
            return (
              <div
                key={t.id}
                role="none"
                className={`wb-tab dbx-doctab${c ? ` e-${c.env}` : ""}`}
                data-path={t.id}
                data-active={on || undefined}
                data-drop-target={dropTarget === t.id || undefined}
                draggable={!renamingThis}
                title={t.kind === "sql" ? `${tip} · 双击或 F2 重命名` : tip}
                onAuxClick={(e) => e.button === 1 && void close(t.id)}
              >
                {renamingThis ? (
                  <DbTabRenameField
                    tabId={dbTabId(t.id)}
                    label={label}
                    active={on}
                    panelId={dbPanelId(t.id)}
                    env={c?.env}
                    connLabel={shortConn ?? "未选连接"}
                    draft={editing?.draft ?? ""}
                    inputRef={renameInput}
                    onDraft={setDraft}
                    onCommit={commitRename}
                    onCancel={cancelRename}
                  />
                ) : (
                <button
                  type="button"
                  id={dbTabId(t.id)}
                  ref={(node) => { if (node) refs.current.set(t.id, node); else refs.current.delete(t.id); }}
                  role="tab"
                  tabIndex={i === rovingIndex ? 0 : -1}
                  aria-selected={on}
                  aria-controls={on ? dbPanelId(t.id) : undefined}
                  aria-keyshortcuts={t.kind === "sql" ? "F2" : undefined}
                  className="wb-tab-main"
                  onClick={() => show(t.id)}
                  onDoubleClick={(e) => { if (t.kind === "sql") { e.preventDefault(); beginRename(t); } }}
                  onKeyDown={(e) => {
                    if (e.key === "F2" && t.kind === "sql") { e.preventDefault(); beginRename(t); return; }
                    onKey(e, i, t.id);
                  }}
                  onDragStart={(e) => startDrag(e, t.id)}
                  onDragOver={(e) => overTab(e, t.id)}
                  onDrop={(e) => dropOnTab(e, t.id)}
                  onDragEnd={endDrag}
                >
                {c && <span className={`dbx-tab-env e-${c.env}`} aria-hidden="true" />}
                {t.kind === "table" ? <TableTabGlyph tab={t} /> : <Icon name={icon} size={16} />}
                {dirty > 0 && <span className="dbx-dirty-dot" role="img" aria-label={`有 ${dirty} 处未写回的改动`} title={`有 ${dirty} 处未写回的改动`} />}
                <span className="wb-tab-name">
                  {label}
                  {/* SQL 控制台标题只有编号，必须常显连接名；表页本身说明了对象，仍只在同名跨连接/未选连接时加消歧。 */}
                  {t.kind === "sql" && (
                    <span className="dbx-tab-conn"> · {shortConn ?? "未选连接"}</span>
                  )}
                  {t.kind === "table" && (sameName || !c) && (
                    <span className="dbx-muted"> · {shortConn ?? "未选连接"}</span>
                  )}
                </span>
                {/* 颜色点之外再给文字：色弱用户和新同事也能一眼看出生产库。 */}
                {c?.env === "prod" && <span className="dbx-tab-prod" title="生产环境：写操作需要确认">生产</span>}
                </button>
                )}
                <button
                  type="button"
                  className="wb-tab-x"
                  aria-label={`关闭 ${label} 标签${c ? ` · ${c.name}` : ""}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void close(t.id);
                  }}
                >
                  <Icon name="close" size={16} />
                </button>
              </div>
            );
          })}
          {db.tabs.length === 0 && (
            <div id="dbx-tab-empty" role="tab" tabIndex={0} aria-selected={docOpen} aria-controls="dbx-panel-empty" className="wb-tab" data-active={docOpen || undefined} onClick={() => dock?.showDocument()} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); dock?.showDocument(); } }}>
              <Icon name="database" size={16} />
              <span className="wb-tab-name">数据库</span>
            </div>
          )}
        </div>
        <DbAllTabsMenu onPick={show} />
        <DbClosedTabsMenu
          onRestore={(id) => { void Promise.resolve(requestRestoreClosedTab(id)).then((restored) => { if (restored) dock?.showDocument(); }); }}
          onRestoreLast={() => { void Promise.resolve(requestRestoreClosedTab()).then((restored) => { if (restored) dock?.showDocument(); }); }}
          onClear={clearRecentlyClosed}
        />
        <button
          type="button"
          className="dbx-tabadd"
          title="新建 SQL 控制台"
          aria-label="新建 SQL 控制台"
          onClick={() => {
            void newConsole();
            dock?.showDocument();
          }}
        >
          <Icon name="plus" size={16} />
        </button>
      </div>
    </DockRegion>
  );
}
