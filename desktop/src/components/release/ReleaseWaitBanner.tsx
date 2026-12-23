import { Icon } from "../ui/icon";
import { waitText, type WaitEvent } from "../../lib/release";

/** 补丁页顶部的重启等待横幅。用户自己停止的等待不再提示。 */
export function ReleaseWaitBanner({ wait, onCancel, onDismiss }: {
  wait: WaitEvent | null;
  onCancel: () => void;
  onDismiss: () => void;
}) {
  if (!wait || wait.targets.every((t) => t.phase === "cancelled")) return null;
  const texts = wait.targets.map((t) => waitText(t, wait.elapsedMs)).join(" · ");
  if (!wait.finished) {
    return <div className="pk-banner" data-tone="warn" role="status">
      <Icon name="refresh" size={16} className="animate-spin" />
      <span>测试环境重启中 · {texts}</span>
      <span className="pk-sp" />
      <button type="button" className="pk-link" onClick={onCancel}>停止等待</button>
    </div>;
  }
  const ok = wait.targets.every((t) => t.phase === "up");
  return <div className="pk-banner" data-tone={ok ? "ok" : "bad"} role="status">
    <Icon name={ok ? "check" : "alertTriangle"} size={16} />
    <span>{ok ? `测试环境已重启 · ${texts}` : texts}</span>
    <span className="pk-sp" />
    <button type="button" className="pk-link" onClick={onDismiss}>知道了</button>
  </div>;
}
