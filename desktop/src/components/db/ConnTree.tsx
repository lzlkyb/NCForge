import { memo, useState } from "react";
import { Icon } from "../ui/icon";
import { EmptyState } from "../ui/EmptyState";
import { ContextMenu, type ContextMenuItem } from "../workspace/ContextMenu";
import { useWorkbenchDock } from "../workspace/WorkbenchDock";
import { ConnObjects } from "./ConnObjects";
import { ConnectionStatus } from "./ConnectionStatus";
import { FavoriteSection } from "./FavoriteSection";
import { PasswordResetDialog } from "./PasswordResetDialog";
import { dbNameOf, ENV_LABEL, type DbConn } from "../../lib/dbApi";
import { connColor, groupConns } from "../../lib/dbConnGroups";
import { isImeComposing } from "../../lib/utils";
import { ensureConnected } from "../../lib/dbConfirm";
import { deleteConn, disconnectConn, duplicateConn, moveConn, newConsole, openDict, openTable, refreshMeta } from "../../lib/dbActions";
import { defaultConnId, loadConns, openConnDialog, rtOf, showObjectFinder, useDbConns, useDbRt, useDbSelector } from "../../lib/dbStore";
import { rankDbObjects } from "../../lib/dbObjectRanking";
import { DB_CONN } from "../../lib/iconTone";
import { DbTreeButton, DbTreeSelection } from "./DbTreeButton";

/**
 * 侧栏：连接列表 + 已连上连接下的对象（收藏 / 表 / 视图）。
 *
 * 单击选择，箭头展开，双击 / Enter 连接并展开；新控制台有独立命令。
 * 筛选框同时筛连接名与表名（含 NC 中文名）。连接按「分组」折成一类，组头可收起。
 */
export const ConnTree = memo(function ConnTree() {
  // 只订阅连接树用到的切片：SQL 执行、结果写回标签不再把整棵连接树重画。
  // rt 整表要订：每个连接行都显示自己的状态（下面用 rtOf 读的就是这一份）。
  useDbRt();
  const db = {
    conns: useDbConns(),
    loaded: useDbSelector((s) => s.loaded),
    loadError: useDbSelector((s) => s.loadError),
  };
  const dock = useWorkbenchDock();
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState<Record<string, boolean>>({});
  /**
   * 收起的**分组**（按组名记，空串是「未分组」不会出现在这里）。
   *
   * 与 `open`（连接展开）分开：一个是「这个分类先不看了」，一个是「这条连接的对象先不看了」，
   * 混在一个表里的话，切分组会连带把用户展开的连接状态弄乱。
   */
  const [closedGroups, setClosedGroups] = useState<Record<string, boolean>>({});
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const [resetConn, setResetConn] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ from: string; over: string | null } | null>(null);
  const activeConn = useDbSelector((s) => s.tabs.find((t) => t.id === s.active)?.connId ?? null);
  const q = filter.trim().toLowerCase();
  const openMatch = () => {
    const connId = activeConn ?? defaultConnId();
    if (!q || !connId) return;
    const rt = rtOf(connId);
    const [match] = rankDbObjects(rt.tables ?? [], q, rt.ncNames ?? {}, db.conns.find(c => c.id === connId) ?? null, rt.currentSchema ?? rt.info?.schema, 1);
    if (match) void openTable(connId, match.name);
  };

  const toggle = (c: DbConn) => {
    const next = !open[c.id];
    setOpen({ ...open, [c.id]: next });
    if (next && rtOf(c.id).status !== "connected") void ensureConnected(c.id);
  };

  /** 从收藏「在连接中定位」：清筛选、展开并滚到该连接。 */
  const locate = (connId: string) => {
    setFilter("");
    setOpen((prev) => ({ ...prev, [connId]: true }));
    if (rtOf(connId).status !== "connected") void ensureConnected(connId);
    requestAnimationFrame(() => {
      document.getElementById(`dbx-conn-${connId}`)?.scrollIntoView?.({ block: "nearest" });
    });
  };

  const connMenu = (c: DbConn, x: number, y: number) => {
    const on = rtOf(c.id).status === "connected";
    setMenu({
      x,
      y,
      items: [
        on
          ? { label: "断开", icon: "power", onSelect: () => void disconnectConn(c.id) }
          : { label: "连接", icon: "plug", onSelect: () => void ensureConnected(c.id) },
        { label: "新建 SQL 控制台", icon: "terminal", onSelect: () => void newConsole(c.id) },
        {
          label: "数据字典",
          icon: "clipboard",
          onSelect: () => {
            void openDict(c.id);
            dock?.showDocument();
          },
        },
        { label: "刷新对象", icon: "refresh", disabled: !on, onSelect: () => void refreshMeta(c.id) },
        {
          label: "重置操作员密码…",
          icon: "key",
          onSelect: () => void ensureConnected(c.id).then((ok) => ok && setResetConn(c.id)),
        },
        { label: "编辑…", icon: "edit", separator: true, onSelect: () => openConnDialog(c.id) },
        { label: "创建连接副本…", icon: "copy", onSelect: () => void duplicateConn(c.id) },
        { label: "删除连接配置…", icon: "trash", danger: true, onSelect: () => void deleteConn(c.id) },
      ],
    });
  };

  /** 连接自身命中，或已读到的对象里有命中的；都没命中就不在筛选结果里占一行。 */
  const connHits = (c: DbConn) => {
    if (!q) return true;
    if (c.name.toLowerCase().includes(q) || c.url.toLowerCase().includes(q)) return true;
    const rt = rtOf(c.id);
    const names = rt.ncNames ?? {};
    return (rt.tables ?? []).some((t) => t.name.toLowerCase().includes(q) || (names[t.name.toLowerCase()] ?? "").includes(q));
  };
  const shown = db.conns.filter(connHits);
  const noFilterHits = !!q && shown.length === 0;

  return (
    <DbTreeSelection><div className="dbx-side">
      <div className="dbx-side-head">
        <span className="min-w-0 truncate" title="数据库连接">数据库连接</span>
        <span className="dbx-sp" />
        <button type="button" className="dbx-ibtn" title="查找数据库对象 · Ctrl+Alt+O" aria-label="查找数据库对象" onClick={() => showObjectFinder()}>
          <Icon name="search" size={16} />
        </button>
        <button type="button" className="dbx-ibtn" title="新建连接" aria-label="新建连接" onClick={() => openConnDialog(null)}>
          <Icon name="plus" size={16} />
        </button>
        <button
          type="button"
          className="dbx-ibtn"
          title="更多"
          aria-label="更多连接操作"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setMenu({
              x: r.left,
              y: r.bottom + 4,
              items: [
                { label: "从 NC prop.xml 导入", icon: "download", onSelect: () => openConnDialog(null, "prop") },
                {
                  label: "数据字典",
                  icon: "clipboard",
                  onSelect: () => {
                    void openDict(activeConn ?? defaultConnId());
                    dock?.showDocument();
                  },
                },
                { label: "刷新连接列表", icon: "refresh", onSelect: () => void loadConns() },
              ],
            });
          }}
        >
          <Icon name="more" size={16} />
        </button>
      </div>
      <input
        className="dbx-inp sm dbx-side-filter"
        value={filter}
        placeholder="搜索表名 / 中文名 / 连接"
        title="输入表名或中文名，按 Enter 打开当前连接中匹配的表"
        aria-keyshortcuts="Enter"
        aria-label="筛选连接与表"
        spellCheck={false}
        onChange={(e) => setFilter(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !isImeComposing(e.nativeEvent)) { e.preventDefault(); openMatch(); }
        }}
      />
      <div className="dbx-tree">
        <FavoriteSection filter={q} onLocate={locate} />
        {db.loaded && !db.loadError && db.conns.length === 0 && (
          <EmptyState
            icon="database"
            description="还没有数据库连接。可从 NC prop.xml 导入，或手动填写。"
            className="py-8"
            iconSize={24}
            action={
              <button type="button" className="dbx-btn" onClick={() => openConnDialog(null)}>
                <Icon name="plus" size={16} />
                新建连接
              </button>
            }
          />
        )}
        {noFilterHits && <p className="dbx-tree-note">没有匹配「{filter.trim()}」的连接或对象。</p>}
        {groupConns(shown).map((g) => {
          // 筛选时强制展开：搜出来的连接藏在收起的组里等于没搜到。
          const collapsed = !q && !!closedGroups[g.name];
          return (
            <div key={g.name || "loose"} className="dbx-cgroup">
              {g.name && (
                <button
                  type="button"
                  className="dbx-cgroup-head"
                  aria-expanded={!collapsed}
                  title={collapsed ? `展开分组「${g.name}」` : `收起分组「${g.name}」`}
                  onClick={() => setClosedGroups((prev) => ({ ...prev, [g.name]: !prev[g.name] }))}
                >
                  <Icon name={collapsed ? "chevronRight" : "chevronDown"} size={16} />
                  <span className="dbx-cgroup-name">{g.name}</span>
                  <span className="dbx-cgroup-count">{g.conns.length}</span>
                </button>
              )}
              {!collapsed && g.conns.map((c) => {
                const rt = rtOf(c.id);
                // 筛选时只展开「确实有命中子对象」的连接，不再把所有已连接连接全铺开。
                const names = rt.ncNames ?? {};
                const childHit = !!q && (rt.tables ?? []).some((t) => t.name.toLowerCase().includes(q) || (names[t.name.toLowerCase()] ?? "").includes(q));
                const expanded = !!open[c.id] || childHit;
                const color = connColor(c);
                return (
                  <div key={c.id}>
                    <DbTreeButton itemKey={`connection:${c.id}`} onOpen={() => { setOpen(prev => ({ ...prev, [c.id]: true })); if (rt.status !== "connected") void ensureConnected(c.id); }}
                      id={`dbx-conn-${c.id}`}
                      type="button"
                      className="dbx-crow"
                      data-active={activeConn === c.id || undefined}
                      data-color={color ?? undefined}
                      aria-expanded={expanded}
                      aria-controls={expanded ? `dbx-objects-${c.id}` : undefined}
                      data-drop={drag?.over === c.id && drag.from !== c.id ? "" : undefined}
                      title={`${c.user}@${c.url}${c.note ? `\n${c.note}` : ""}`}
                      draggable
                      onDragStart={() => setDrag({ from: c.id, over: null })}
                      onDragOver={(e) => {
                        e.preventDefault();
                        if (drag && drag.over !== c.id) setDrag({ ...drag, over: c.id });
                      }}
                      onDrop={() => {
                        if (drag) void moveConn(drag.from, c.id);
                        setDrag(null);
                      }}
                      onDragEnd={() => setDrag(null)}
                      onKeyDown={event => {
                        if (event.key === "ArrowRight" && !expanded || event.key === "ArrowLeft" && expanded) { event.preventDefault(); toggle(c); }
                        if (event.key === "ContextMenu" || event.key === "F10" && event.shiftKey) { event.preventDefault(); const rect = event.currentTarget.getBoundingClientRect(); connMenu(c, rect.left, rect.bottom); }
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        connMenu(c, e.clientX, e.clientY);
                      }}
                    >
                      <span aria-hidden="true" onDoubleClick={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); toggle(c); }}><Icon name={expanded ? "chevronDown" : "chevronRight"} size={16} /></span>
                      <Icon name={DB_CONN.icon} tone={DB_CONN.tone} size={16} />
                      <span className="dbx-conn-label"><b>{c.name}</b><span className="u">{c.user}@{dbNameOf(c.url)}</span></span>
                      <span className="dbx-conn-env" data-prod={c.env === "prod" || undefined}>{ENV_LABEL[c.env]}</span>
                      <ConnectionStatus status={rt.status} />
                    </DbTreeButton>
                    {expanded && <div id={`dbx-objects-${c.id}`}>
                      {rt.status === "connected" && <ConnObjects connId={c.id} filter={q} />}
                    </div>}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
      {resetConn && <PasswordResetDialog connId={resetConn} onClose={() => setResetConn(null)} />}
    </div></DbTreeSelection>
  );
});
