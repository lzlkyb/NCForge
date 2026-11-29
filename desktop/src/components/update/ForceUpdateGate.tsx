import { useEffect } from "react";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/button";
import { friendlyError, useUpdate } from "../../contexts/UpdateContext";
import { useForceUpdate } from "../../hooks/useForceUpdate";
import { invoke } from "../../lib/tauri";
import "./force-update.css";

/**
 * 强制更新遮罩：当前版本低于策略门槛时覆盖整个界面。
 *
 * 三条刻意保留的出口（不是漏洞，是产品决定）：
 *   1. **「退出应用」** —— 不能把用户关在一个既不能用也不能关的窗口里。它会丢失未保存
 *      修改，所以按钮文案与说明里都写明了。
 *   2. **「重新检查」** —— 发布方撤销强制后，用户不必等 5 分钟轮询。
 *   3. **Esc / 点遮罩无效** —— 这是与普通弹窗唯一的区别，`onClose` 是空函数。
 *
 * 判定完全来自后端 `check_update_policy`（fail-open），这里不做版本比较：
 * 前端再算一遍只会多一个可能与后端不一致的地方。
 */
export function ForceUpdateGate() {
  const { verdict, checking: checkingPolicy, refresh } = useForceUpdate();
  const {
    status, update, progress, progressIndeterminate, error, errorCode,
    checkForUpdate, downloadAndInstall, restart,
  } = useUpdate();
  const mandatory = verdict?.mandatory === true;

  // 判定为强制后必须确保拿到可下载的版本信息：downloadAndInstall 依赖 update 已存在。
  // 自动检查失败时不重试（会变成请求循环），用户点主按钮也会再试一次。
  useEffect(() => {
    if (mandatory && !update) void checkForUpdate();
  }, [mandatory, update, checkForUpdate]);

  if (!mandatory) return null;

  const min = verdict.minSupportedVersion ?? "";
  const latest = update?.version ?? verdict.latestVersion ?? min;
  const downloading = status === "downloading";
  const installing = status === "installing";
  const ready = status === "ready";
  const busy = downloading || installing;
  const failed = status === "error";
  const reason = verdict.message?.trim() || "当前版本不再受支持，请安装新版本后继续使用。";

  const runPrimary = () => {
    if (busy) return;
    if (ready) return void restart();
    if (update) downloadAndInstall();
    else void checkForUpdate();
  };

  const label = ready
    ? "重启并安装"
    : downloading
      ? `下载中 ${progressIndeterminate ? "" : `${Math.round(progress)}%`}`.trim()
      : installing
        ? "正在安装…"
        : failed
          ? "重试"
          : update
            ? `立即更新到 v${latest}`
            : "正在获取最新版本…";

  return <Modal
    open
    onClose={() => undefined}
    closeOnOverlay={false}
    zIndex={1200}
    ariaLabel="必须更新才能继续使用"
    className="modal-surface force-update w-[var(--w-modal-sm)]"
  >
    <div className="force-update-head">
      <span className="force-update-mark" aria-hidden="true">!</span>
      <h2>需要更新才能继续使用</h2>
    </div>
    <p className="force-update-reason">{reason}</p>
    <dl className="force-update-versions">
      <div><dt>当前版本</dt><dd>v{verdict.currentVersion}</dd></div>
      <div><dt>最低要求</dt><dd>v{min}</dd></div>
    </dl>
    {downloading && !progressIndeterminate
      ? <div className="force-update-bar" role="progressbar" aria-valuenow={Math.round(progress)} aria-valuemin={0} aria-valuemax={100}>
          <span style={{ width: `${Math.max(2, progress)}%` }} />
        </div>
      : null}
    {failed && error
      ? <p className="force-update-error" role="alert">{friendlyError(error, errorCode).friendly}</p>
      : null}
    <div className="force-update-actions">
      <Button variant="ghost" size="sm" onClick={() => void invoke("app_quit").catch(() => undefined)} title="未保存的修改会丢失">
        退出应用（不保存）
      </Button>
      <Button onClick={runPrimary} disabled={busy || (!update && !failed)}>
        {label}
      </Button>
    </div>
    <div className="force-update-foot">
      <span>更新后无需重新登录，工作区与配置会保留。</span>
      <button type="button" onClick={() => void refresh()} disabled={checkingPolicy}>
        {checkingPolicy ? "检查中…" : "重新检查"}
      </button>
    </div>
  </Modal>;
}
