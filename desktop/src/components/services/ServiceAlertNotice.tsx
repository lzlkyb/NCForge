import { useEffect, useId, useState, type ReactNode } from "react";
import { Icon, type IconName } from "../ui/icon";

// 只记「已读后收起」，不持久化为已解决。页面重挂载不会重新占满控制台。
// 有界会话记忆避免打开很多工程后持续累积。
const collapsedEvents = new Map<string, string>();
interface AlertIdentity { scope: string; eventKey: string | null; known: boolean; }

export function useServiceAlertMemory(identities: AlertIdentity[]) {
  useEffect(() => {
    for (const { scope, eventKey, known } of identities) {
      // 加载中不是恢复；只在已知恢复或原因/轮次改变时重置这一类提示。
      if (known && collapsedEvents.get(scope) !== eventKey) collapsedEvents.delete(scope);
    }
  });
}

export function ServiceAlertNotice({ scope, eventKey, title, icon, warning, actions, children }: {
  scope: string;
  eventKey: string;
  title: string;
  icon: IconName;
  warning?: boolean;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(() => collapsedEvents.get(scope) !== eventKey);
  const detailId = useId();
  const toggle = () => {
    if (expanded) {
      collapsedEvents.set(scope, eventKey);
      if (collapsedEvents.size > 96) collapsedEvents.delete(collapsedEvents.keys().next().value!);
    } else collapsedEvents.delete(scope);
    setExpanded(!expanded);
  };
  return <div className="sv-alert sv-alert-disclosure" data-tone={warning ? "warn" : undefined} role="group" aria-label={title}>
    <Icon name={icon} size={16} className="sv-alert-symbol" />
    <div className="sv-alert-main">
      <div className="sv-alert-heading">
        <span className="sv-alert-title">{title}</span>
        <div className="sv-alert-actions">
          {actions}
          <button type="button" className="sv-btn sv-alert-toggle" onClick={toggle}
            aria-expanded={expanded} aria-controls={detailId} aria-label={(expanded ? "收起" : "展开") + title + "详情"}
            title={expanded ? "收起详情，风险提醒仍保留" : "展开详情"}>
            <Icon name={expanded ? "close" : "chevronDown"} size={16} />
            {!expanded && "详情"}
          </button>
        </div>
      </div>
      <div className="sv-alert-detail" id={detailId} hidden={!expanded}>{children}</div>
    </div>
  </div>;
}
