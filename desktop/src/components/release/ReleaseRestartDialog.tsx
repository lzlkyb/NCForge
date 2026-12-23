import { useState } from "react";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { RESTART_TARGETS, releaseErrorText, releaseRestart, type RestartTarget } from "../../lib/release";
import { toast } from "../ui/toast";

/** 重启测试环境。是否允许由服务端决定，客户端不按环境名猜；确认后进度看补丁页顶部的等待横幅。 */
export function ReleaseRestartDialog({ envId, onClose }: { envId: string; onClose: () => void }) {
  const [target, setTarget] = useState<RestartTarget>("all");
  const [busy, setBusy] = useState(false);
  const restart = async () => {
    setBusy(true);
    try {
      const outcome = await releaseRestart(envId, target);
      toast(outcome.msg || "已发出重启命令", "success");
      onClose();
    } catch (e) {
      toast(`重启失败：${releaseErrorText(e)}`, "error");
      setBusy(false);
    }
  };
  return <ConfirmDialog open title="重启测试环境？" variant="destructive" confirmLabel={busy ? "重启中…" : "重启"} confirmDisabled={busy}
    description="会用服务端配置的脚本停止并重新启动 NC，期间测试环境不可用。有发版行正在执行时服务端会拒绝。"
    onCancel={onClose} onConfirm={() => void restart()}>
    <div className="rl-field" role="radiogroup" aria-label="重启哪些系统"><span>重启哪些系统</span>
      {RESTART_TARGETS.map((t) => <label key={t.value} className="rl-check">
        <input type="radio" name="rl-target" checked={target === t.value} disabled={busy} onChange={() => setTarget(t.value)} />{t.label}
      </label>)}
    </div>
  </ConfirmDialog>;
}
