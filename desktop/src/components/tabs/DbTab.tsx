import { useEffect, useRef } from "react";
import "../../db-console.css";
import "../../db-workbench.css";
import "../../db-editing.css";
import "../../db-result-workbench.css";
import { DbObjectFinder } from "../db/DbObjectFinder";
import { DockRegion } from "../workspace/WorkbenchDock";
import { Icon } from "../ui/icon";
import { EmptyState } from "../ui/EmptyState";
import { DbMessages } from "../db/DbMessages";
import { ConnTree } from "../db/ConnTree";
import { ConnDialog } from "../db/ConnDialog";
import { DbDocTabs } from "../db/DbDocTabs";
import { DictWorkspace } from "../md/DictWorkspace";
import { SqlConsole } from "../db/SqlConsole";
import { TablePage } from "../db/TablePage";
import { ComparisonWorkspace } from "../db/ComparisonWorkspace";
import { ViewActivityContext, useViewActive } from "../../lib/viewActivity";
import { newConsole, openDict } from "../../lib/dbActions";
import { showObjectFinder, defaultConnId, loadConns, openConnDialog, openSqlTab, restoreClosedTab, useActiveDbTab, useDbSelector, type DbTabItem, type SqlTab } from "../../lib/dbStore";
import { dbPanelId, dbTabId } from "../../lib/dbPendingSessions";

function sameDocument(a: DbTabItem | null, b: DbTabItem | null): boolean {
  if (a === b) return true;
  if (a?.kind !== "sql" || b?.kind !== "sql" || a.id !== b.id) return false;
  // The result panel subscribes to its own presentation. Its tabs shouldn't rerender the editor or document shell.
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof SqlTab)[]);
  keys.delete("view");
  keys.delete("resultLayout");
  keys.delete("resultPair");
  return [...keys].every(key => a[key] === b[key]);
}

/**
 * 数据库页（多连接 SQL 客户端 + 数据字典文档）。
 *
 * 布局照 design/NCForge-数据库升级-设计稿-2026-10-30.html：侧栏连接树、主标签条里的文档标签、
 * 文档区放 SQL 控制台、表页或数据字典。读写权限由数据库账号决定，这里只负责让人看清连的是哪个库。
 *
 * 数据字典是这一页的一种文档标签（见 `DictWorkspace`），不再单独占主导航位：
 * 它读的就是这个库的 `md_*` 元数据，跟连接树/连接选择是同一件事；单独成页时
 * 用户还得在两边各自确认「这是哪个库」。
 */
export function DbTab() {
  // 整页只跟着「当前标签」和几个计数走：别的标签跑查询、连接状态变化不重画整页
  const tab = useActiveDbTab(sameDocument);
  const active = useViewActive();
  const lastSqlId = useRef<string | null>(null), lastTableId = useRef<string | null>(null);
  if (tab?.kind === "sql") lastSqlId.current = tab.id;
  if (tab?.kind === "table") lastTableId.current = tab.id;
  // Keep the single SQL editor and the table navigation path across document types.
  const retainedSql = useDbSelector(s => {
    if (!lastSqlId.current) return null;
    // Closing the last-shown SQL tab from a table or dictionary must leave the other SQL views mounted.
    return s.tabs.find(t => t.kind === "sql" && t.id === lastSqlId.current) ?? s.tabs.find(t => t.kind === "sql") ?? null;
  }, sameDocument);
  const retainedTable = useDbSelector(s => {
    const document = s.tabs.find(t => t.id === lastTableId.current);
    return document?.kind === "table" ? document : null;
  });
  const trail = retainedTable?.trail;
  const tableParents = useDbSelector(s => (trail ?? []).flatMap(step => {
    const parent = s.tabs.find(t => t.id === step.tabId);
    return parent?.kind === "table" ? [parent] : [];
  }), (a, b) => a.length === b.length && a.every((parent, index) => parent === b[index]));
  const db = {
    loaded: useDbSelector((s) => s.loaded),
    tabs: { length: useDbSelector((s) => s.tabs.length) },
    conns: { length: useDbSelector((s) => s.conns.length) },
    objectFinder: useDbSelector((s) => s.objectFinder),
    closedCount: useDbSelector((s) => s.recentlyClosed.length),
    loadError: useDbSelector((s) => s.loadError),
  };

  useEffect(() => {
    if (!db.loaded) void loadConns();
  }, [db.loaded]);

  // 第一次进来有连接但没有任何标签：先给一个控制台，省一次点击（不自动连库，等第一次执行再连）。
  // 只在**首次**自动建：以前依赖 `empty` 做条件，关掉最后一个标签会立刻又冒出一个 `SQL 1`，
  // × 看起来点了没用，刚关掉那份草稿也没了入口。现在空态由下面的按钮接手。
  const seeded = useRef(false);
  useEffect(() => {
    if (seeded.current) return;
    if (!db.loaded || db.tabs.length > 0 || db.conns.length === 0) return;
    seeded.current = true;
    openSqlTab(defaultConnId());
  }, [db.loaded, db.tabs.length, db.conns.length]);

  return (
    <>
      {tab?.kind === "dict" && <DictWorkspace tabId={tab.id} />}
      <ViewActivityContext.Provider value={active && tab?.kind !== "dict"}>
          <DockRegion region="sidebar"><ConnTree /></DockRegion>
          <DockRegion region="document">
            <div className="dbx-page" role="tabpanel" hidden={tab?.kind === "dict"} id={tab && tab.kind !== "dict" ? dbPanelId(tab.id) : "dbx-panel-empty"} aria-labelledby={tab && tab.kind !== "dict" ? dbTabId(tab.id) : "dbx-tab-empty"}>
              <DbMessages />
              <div className="dbx-document-host" hidden={tab?.kind !== "sql"}>
                <ViewActivityContext.Provider value={active && tab?.kind === "sql"}>
                  {retainedSql?.kind === "sql" && <SqlConsole tab={retainedSql} />}
                </ViewActivityContext.Provider>
              </div>
              <div className="dbx-document-host" hidden={tab?.kind !== "table"}>
                {retainedTable && [...tableParents, retainedTable].map(table => <div key={table.id} className="dbx-document-host" hidden={table.id !== retainedTable.id}>
                  <ViewActivityContext.Provider value={active && tab?.kind === "table" && table.id === tab.id}>
                    <TablePage tab={table} />
                  </ViewActivityContext.Provider>
                </div>)}
              </div>
              {tab?.kind === "compare" && <ComparisonWorkspace tab={tab} />}
              {!tab && (
                <EmptyState
                  icon="database"
                  className="dbx-empty"
                  description={
                    db.loadError
                      ? "连接列表暂不可用，请在上方数据库消息中重试。"
                      : db.conns.length === 0
                        ? "还没有数据库连接。可以从 NC prop.xml 导入，或手动填写 / 导入 .properties。"
                        : "选一个连接开始写 SQL，或直接查数据字典。"
                  }
                  action={
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      {db.loadError ? (
                        <button type="button" className="dbx-btn pri" onClick={() => void loadConns()}>
                          <Icon name="refresh" size={16} />
                          重试读取连接
                        </button>
                      ) : db.conns.length === 0 ? (
                        <>
                          <button type="button" className="dbx-btn pri" onClick={() => openConnDialog(null)}>
                            <Icon name="plus" size={16} />
                            新建连接
                          </button>
                          <button type="button" className="dbx-btn" onClick={() => openConnDialog(null, "prop")}>
                            <Icon name="download" size={16} />从 prop.xml 导入
                          </button>
                        </>
                      ) : (
                        <>
                          <button type="button" className="dbx-btn pri" onClick={() => void newConsole()}>
                            <Icon name="terminal" size={16} />
                            新建 SQL 控制台
                          </button>
                          <button type="button" className="dbx-btn" onClick={() => void openDict(defaultConnId())}>
                            <Icon name="clipboard" size={16} />
                            数据字典
                          </button>
                        </>
                      )}
                      {db.closedCount > 0 && (
                        <button type="button" className="dbx-btn" onClick={() => restoreClosedTab()}>
                          <Icon name="history" size={16} />
                          恢复上次关闭
                        </button>
                      )}
                    </div>
                  }
                />
              )}
            </div>
          </DockRegion>
      </ViewActivityContext.Provider>
      <DbDocTabs />
      <ConnDialog />
      {db.objectFinder && <DbObjectFinder connId={defaultConnId()} onClose={()=>showObjectFinder(false)} />}
    </>
  );
}
