import { listCommands } from "../../lib/commandRegistry";
import { APP_INFO } from "../../lib/about";
import { hasWorkbenchSidebar, PAGES } from "../../lib/pages";
import { toggleRail, toggleSide, useRailExpanded, useSideOpen } from "../../lib/layoutStore";
import { openPalette } from "../../lib/paletteStore";
import { requestSettingsSection } from "../../lib/settingsJump";
import { setSession, useWorkspaceSelector } from "../../lib/workspaceSession";
import { Menu, MenuItem } from "../ui/Menu";
import { Icon, type IconName } from "../ui/icon";
import { restoreWorkbenchLayout, selectWorkbenchLayout, updateWorkbenchLayout, useWorkbenchLayout, WORKBENCH_MODES } from "../../lib/workbenchLayout";
import type { ReactNode } from "react";
import { useHistoryRestorePath } from "../../lib/historyRestoreGuard";

const navigate = (tab: string) => window.dispatchEvent(new CustomEvent("ncforge-navigate", { detail: tab }));

/** 历史视图 / 弹框 key：不是页面，由 App 的 ncforge-navigate 兼容分支映射到具体视图。 */
const VIEW_ACTIONS: { label: string; icon: IconName; tab: string }[] = [
  { label: "全工程搜索", icon: "search", tab: "search" },
  { label: "NC 服务", icon: "power", tab: "services" },
  { label: "补丁打包", icon: "package", tab: "patch" },
  { label: "工程关联", icon: "plug", tab: "linked" },
  { label: "数据字典", icon: "database", tab: "dict" },
];
/** 隐藏入口的页面（日志排查）由 PAGES 派生，不在菜单里再抄一份页面表（P1-15）。 */
const PAGE_ACTIONS = PAGES.filter((p) => p.railMore).map((p) => ({ label: p.label, icon: p.icon, tab: p.key }));
const APPLICATION_ACTIONS: { label: string; icon: IconName; tab: string }[] = [...VIEW_ACTIONS, ...PAGE_ACTIONS];

export function ApplicationMenu() {
  const settings = (section: string) => { requestSettingsSection(section); navigate("settings"); };
  return <Menu align="left" portal trigger={(open, toggle) => <button type="button" className="wb-header-icon" aria-label="应用菜单"
    title="应用菜单" aria-haspopup="menu" aria-expanded={open} onClick={toggle}><Icon name="more" size={20} /></button>}>
    {(close) => <>
      <MenuItem label="命令面板" icon="terminal" onClick={() => { close(); openPalette("cmd"); }} />
      {APPLICATION_ACTIONS.map((action) => <MenuItem key={action.tab} label={action.label} icon={action.icon}
        onClick={() => { close(); navigate(action.tab); }} />)}
      <div className="wb-menu-separator" role="separator" />
      <MenuItem label="设置" icon="settings" onClick={() => { close(); navigate("settings"); }} />
      <MenuItem label="快捷键" icon="keyboard" onClick={() => { close(); settings("快捷键"); }} />
      <MenuItem label={`关于 ${APP_INFO.name}`} icon="info" onClick={() => { close(); settings("关于"); }} />
    </>}
  </Menu>;
}

export function LayoutMenu({ activeTool = "files", editorActions, readingActions }: { activeTool?: string; editorActions?: (close: () => void) => ReactNode; readingActions?: (close: () => void) => ReactNode }) {
  const sideOpen = useSideOpen();
  const railExpanded = useRailExpanded();
  const panelOpen = useWorkspaceSelector((s) => s.panelOpen);
  const splitPath = useWorkspaceSelector((s) => s.splitPath);
  const layout = useWorkbenchLayout();
  const restoring = !!useHistoryRestorePath();
  const check = (active: boolean) => active ? <Icon name="check" size={16} /> : undefined;
  return <Menu portal trigger={(open, toggle) => <button type="button" className={editorActions ? "wb-outline-btn wb-code-layout-btn" : "wb-header-icon"} aria-label={editorActions ? "编辑器布局" : "工作台布局"}
    title={editorActions ? "编辑器分组与阅读布局" : "工作台布局"} aria-haspopup="menu" aria-expanded={open} onClick={toggle}><Icon name={editorActions ? "columns" : "panel"} size={16} />{editorActions && <><span>布局</span><Icon name="chevronDown" size={16} /></>}</button>}>
    {(close) => {
      const split = listCommands().find((command) => command.id === (splitPath ? "tab.splitClose" : "tab.split"));
      return <>
        {editorActions && <><p className="wb-menu-caption">编辑器分组</p>{editorActions(close)}<div className="wb-menu-separator" role="separator" /></>}
        {readingActions && <><p className="wb-menu-caption">阅读布局</p>{readingActions(close)}<div className="wb-menu-separator" role="separator" /></>}
        {WORKBENCH_MODES.map(mode => <MenuItem key={mode.id} label={mode.label} disabled={restoring} active={layout.mode === mode.id} trailing={check(layout.mode === mode.id)}
          onClick={() => { close(); selectWorkbenchLayout(mode.id); if (activeTool !== "files") navigate("files"); }} />)}
        <MenuItem label={layout.locked ? "解除布局锁定" : "锁定当前布局"} icon="lock" active={layout.locked} trailing={check(layout.locked)} onClick={() => { close(); updateWorkbenchLayout({ locked: !layout.locked }); }} />
        <MenuItem label="恢复默认布局" icon="rollback" disabled={restoring} onClick={() => { close(); restoreWorkbenchLayout(); if (activeTool !== "files") navigate("files"); }} />
        <div className="wb-menu-separator" role="separator" />
        {hasWorkbenchSidebar(activeTool) && <MenuItem label={activeTool === "settings" ? "设置分类" : "资源侧栏"} icon="panel" active={sideOpen} trailing={check(sideOpen)} onClick={() => { close(); toggleSide(); }} />}
        <MenuItem label="展开主导航" icon="layoutRows" active={railExpanded} trailing={check(railExpanded)} onClick={() => { close(); toggleRail(); }} />
        <MenuItem label={activeTool === "files" ? "底部面板" : "代码底部面板"} icon="terminal" disabled={restoring} active={panelOpen} trailing={check(panelOpen)} onClick={() => { close(); setSession({ panelOpen: (v) => !v }); if (activeTool !== "files") navigate("files"); }} />
        {!editorActions && <><div className="wb-menu-separator" role="separator" />
        <MenuItem label={splitPath ? "关闭代码分屏" : "代码左右分屏"} icon="columns" disabled={!split} onClick={() => { close(); split?.run(); if (activeTool !== "files") navigate("files"); }} /></>}
      </>;
    }}
  </Menu>;
}
