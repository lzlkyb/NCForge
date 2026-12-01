import type { RefObject } from "react";
import { Icon } from "../ui/icon";
import type { DbEnv } from "../../lib/dbApi";

/**
 * SQL 页签的行内重命名输入区。
 *
 * 只换标题编辑区：环境点、连接名和生产字标继续显示，改名时不会丢失“改的是哪个库”。
 * Enter 提交、Esc 取消、失焦提交；组字中的 Enter（含 WebKit 的 keyCode 229）不提交。
 */
export function DbTabRenameField({
  tabId, label, active, panelId, env, connLabel, draft, inputRef, onDraft, onCommit, onCancel,
}: {
  tabId: string;
  label: string;
  active: boolean;
  panelId: string;
  env?: DbEnv;
  connLabel: string;
  draft: string;
  inputRef: RefObject<HTMLInputElement>;
  onDraft: (value: string) => void;
  /** `refocus=false` 用于失焦提交：点到别的标签时不抢回焦点。 */
  onCommit: (refocus?: boolean) => void;
  onCancel: () => void;
}) {
  return (
    <div id={tabId} role="tab" tabIndex={-1} aria-selected={active} aria-controls={active ? panelId : undefined} className="wb-tab-main dbx-tab-editing">
      {env && <span className={`dbx-tab-env e-${env}`} aria-hidden="true" />}
      <Icon name="terminal" size={16} />
      <input
        ref={inputRef}
        className="dbx-tab-rename"
        value={draft}
        aria-label={`重命名 ${label} 标签`}
        placeholder="留空恢复默认名"
        onChange={(e) => onDraft(e.target.value)}
        onBlur={() => onCommit(false)}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          // WebKit 组字首键可能是 keyCode 229 且 isComposing=false；别把输入法的 Enter 当提交。
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter") { e.preventDefault(); onCommit(); }
          else if (e.key === "Escape") { e.preventDefault(); onCancel(); }
        }}
      />
      <span className="dbx-tab-conn"> · {connLabel}</span>
      {env === "prod" && <span className="dbx-tab-prod" title="生产环境：写操作需要确认">生产</span>}
    </div>
  );
}