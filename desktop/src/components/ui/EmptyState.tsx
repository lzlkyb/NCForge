import type { ReactNode } from "react";
import { Icon, type IconName, type IconSize } from "./icon";

/** 同一状态只画一个图标，避免窄面板里的背景图形与文案重叠。 */
export function EmptyState({
  icon,
  title,
  description,
  action,
  iconSize = 24,
  className = "",
}: {
  icon: IconName;
  title?: string;
  description: string;
  action?: ReactNode;
  iconSize?: IconSize;
  className?: string;
}) {
  return (
    <div className={`ui-empty-state flex min-w-0 flex-col items-center justify-center gap-2.5 px-4 text-center ${className}`}>
      <span className="ui-empty-symbol" aria-hidden="true"><Icon name={icon} size={iconSize} /></span>
      {title && <h3 className="max-w-full text-sm font-semibold text-foreground">{title}</h3>}
      <p className="ui-empty-description text-[13px] leading-relaxed text-muted-foreground">{description}</p>
      {action && <div className="ui-empty-actions">{action}</div>}
    </div>
  );
}
