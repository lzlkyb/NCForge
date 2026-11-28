import { useState, useEffect, memo } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getStoredTheme, toggleTheme } from "../../lib/theme";
import { getKeymap, paletteKeyLabel } from "../../lib/keymap";
import { Button } from "../ui/button";
import { APP_INFO } from "../../lib/about";
import { Icon } from "../ui/icon";
import { TitleBarControls } from "./TitleBarControls";
import { ApplicationMenu, LayoutMenu } from "./HeaderMenus";
import { ResourceDownloadEntry } from "../resource/ResourceDownloadEntry";
import { WorkspaceMenu } from "./WorkspaceMenu";
import { ServiceStatusButton } from "../workspace/ServiceStatusButton";
import { ToolReturnEntry } from "./ToolReturnEntry";
import { useWorkspaceSelector } from "../../lib/workspaceSession";

/**
 * 应用标题栏（40px，横跨整个窗口）：品牌、工作区、全局入口与原生窗口控件。
 *
 * 与 cc-bridge 版 Header 的差异：剥去了「服务启停按钮」「安全徽章」「挂起命令胶囊」
 * 等业务件，保留全部 chrome 范式——拖拽区划分（data-tauri-drag-region）、
 * 窗口控件。业务按钮加在右侧 group 里即可。
 */
function HeaderImpl({
  onOpenPalette,
  activeTool = "files",
}: {
  /** 打开「转到文件 / 类型 / 命令」浮层（App.tsx 接线）。 */
  onOpenPalette?: () => void;
  activeTool?: string;
}) {
  const [dark, setDark] = useState(() => getStoredTheme() === "dark");
  const windowsClient = isTauri() && navigator.userAgent.includes("Windows");
  const [nativeCaption, setNativeCaption] = useState(windowsClient);
  const dragRegion = nativeCaption ? undefined : "";
  useEffect(() => {
    if (!windowsClient) return;
    let active = true;
    void getCurrentWindow().isDecorated().then(decorated => {
      if (active) setNativeCaption(decorated);
    }).catch(() => {});
    return () => { active = false; };
  }, [windowsClient]);
  useEffect(() => {
    if (nativeCaption) void getCurrentWindow().setTheme(dark ? "dark" : "light").catch(() => {});
  }, [nativeCaption, dark]);
  const activePath = useWorkspaceSelector(s => s.activePath);
  // 提示里的快捷键跟随快捷键方案（设置页切换后立即变）
  const [keymap, setKeymapState] = useState(getKeymap);
  useEffect(() => {
    const on = () => setKeymapState(getKeymap());
    window.addEventListener("ncforge-keymap-change", on);
    return () => window.removeEventListener("ncforge-keymap-change", on);
  }, []);

  // 主题由 lib/theme 统一管理，这里只同步图标状态
  useEffect(() => {
    const onTheme = (e: Event) =>
      setDark((e as CustomEvent<"dark" | "light">).detail === "dark");
    window.addEventListener("themechange", onTheme);
    return () => window.removeEventListener("themechange", onTheme);
  }, []);

  return (
    <header
      data-tauri-drag-region={dragRegion}
      data-native-caption={nativeCaption || undefined}
      className="app-header app-topbar flex shrink-0 items-center gap-2 pl-3"
    >
      {/* 左侧：品牌（兼作拖拽区） */}
      {!nativeCaption && <div data-tauri-drag-region className="app-brand">
        <img data-tauri-drag-region src="/icon.png" alt={APP_INFO.name} width={20} height={20} className="app-brand-logo" draggable={false} />
        <span data-tauri-drag-region className="app-brand-name">{APP_INFO.name}</span>
      </div>}
      <div className="wb-header-menus" data-tauri-drag-region="false">
        <ApplicationMenu />
        <span className="wb-header-divider" aria-hidden="true" />
        <WorkspaceMenu />
      </div>

      {/* 无系统标题栏，留出拖拽区域。 */}
      <div data-tauri-drag-region={dragRegion} className="wb-header-search-slot flex min-w-0 flex-1 items-center self-stretch">
        {onOpenPalette && <button type="button" className="wb-global-search" data-tauri-drag-region="false" onClick={onOpenPalette} title="搜索文件、正文、符号和命令" aria-label="搜索文件、正文、符号和命令">
          <Icon name="search" size={14} /><span>搜索文件、正文、符号和命令…</span><kbd>{paletteKeyLabel("file", keymap)}</kbd>
        </button>}
      </div>

      {/* 右侧：搜索 / 主题 / 窗口控件 */}
      <div data-tauri-drag-region="false" className="flex shrink-0 items-center gap-1">
        <ToolReturnEntry />
        <ServiceStatusButton header />
        <ResourceDownloadEntry />
        {(activeTool !== "files" || !activePath) && <LayoutMenu activeTool={activeTool} />}
        <Button
          variant="ghost"
          size="icon"
          className="wb-header-icon"
          onClick={() => toggleTheme()}
          title={dark ? "切换浅色主题" : "切换深色主题"}
          aria-label={dark ? "切换浅色" : "切换深色"}
        >
          <Icon name={dark ? "sun" : "moon"} size={18} />
        </Button>

        {!nativeCaption && <TitleBarControls />}
      </div>
    </header>
  );
}

export const Header = memo(HeaderImpl);
