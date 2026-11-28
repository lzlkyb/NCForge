import { useState, useEffect, useCallback } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Icon } from "../ui/icon";
import { toast } from "../ui/toast";

/**
 * 自定义窗口控件：最小化、最大化/还原、关闭（**关闭 = 退出应用**）。
 * 无系统标题栏（decorations: false）时替代原生按钮。
 */

/** 纯浏览器 dev（非 Tauri WebView）里 getCurrentWindow 会同步抛错——兜住返回 null。 */
function tryWin(): ReturnType<typeof getCurrentWindow> | null {
  try {
    return getCurrentWindow();
  } catch {
    return null;
  }
}

export function TitleBarControls() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const win = tryWin();
    if (!win) return;
    let timer: ReturnType<typeof setTimeout>;
    let revision = 0;
    const read = (current: number) => void win.isMaximized().then(value => {
      if (!cancelled && current === revision) setMaximized(value);
    }).catch(() => {});
    read(revision);
    const unlisten = win.onResized(() => {
      // Free resize arrives per pixel. Only the final state can update the caption.
      const current = ++revision;
      clearTimeout(timer);
      timer = setTimeout(() => read(current), 80);
    });

    return () => {
      cancelled = true;
      clearTimeout(timer);
      void unlisten.then((fn) => fn()).catch(() => {});
    };
  }, []);

  // 只有用户点击后的失败需要打扰用户；初始化/监听的探测失败继续保持安静。
  const runWindowAction = useCallback((label: string, action: (win: NonNullable<ReturnType<typeof tryWin>>) => Promise<void>) => {
    const win = tryWin();
    if (!win) return; // 纯浏览器 dev 没有窗口能力，不报假错误。
    try {
      void action(win).catch(() => toast.error(`${label}失败，请重试`));
    } catch {
      toast.error(`${label}失败，请重试`);
    }
  }, []);

  const minimize = useCallback(() => {
    runWindowAction("最小化", win => win.minimize());
  }, [runWindowAction]);

  const toggleMaximize = useCallback(() => {
    runWindowAction("切换最大化状态", win => win.toggleMaximize());
  }, [runWindowAction]);

  const close = useCallback(() => {
    // 必须是 close() 而不是 hide()：
    //
    // 点 X = 退出应用（2026-10-31 起没有托盘、不常驻后台）。而「退出前先问未提交
    // 事务」的逻辑全在后端的 `CloseRequested` 里（main.rs + commands/quit_cmds.rs），
    // hide() 根本不触发那个事件，等于绕过守卫直接把事务丢掉。
    //
    // 注意：这靠 `capabilities/default.json` 里的 `core:window:allow-close`，
    // 没那条权限的话 IPC 会被 ACL 拦掉、按钮变成完全没反应。
    runWindowAction("退出", win => win.close());
  }, [runWindowAction]);

  const btnCls = "wb-window-button";

  return (
    <div className="wb-window-controls" data-tauri-drag-region="false">
      {/* 最小化 */}
      <button
        type="button"
        className={btnCls}
        onClick={minimize}
        title="最小化"
        aria-label="最小化"
      >
        <Icon name="minimize" size={16} />
      </button>

      {/* 最大化 / 还原 */}
      <button
        type="button"
        className={btnCls}
        onClick={toggleMaximize}
        title={maximized ? "还原" : "最大化"}
        aria-label={maximized ? "还原" : "最大化"}
      >
        <Icon name={maximized ? "restore" : "maximize"} size={16} />
      </button>

      {/* 关闭（= 退出应用；有未提交的事务会先弹确认） */}
      <button
        type="button"
        className={`${btnCls} wb-window-close`}
        onClick={close}
        title="退出"
        aria-label="退出"
      >
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}
