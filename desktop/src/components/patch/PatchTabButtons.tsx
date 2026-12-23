import { Icon } from "../ui/icon";

export type PatchTab = "stage" | "md" | "check" | "recent";

/** 补丁页右侧页签按钮。「最近发版」只在配置了发版环境时出现。 */
export function PatchTabButtons({ tab, onTab, tablesMissing, showRecent }: {
  tab: PatchTab;
  onTab: (tab: PatchTab) => void;
  tablesMissing: number;
  showRecent: boolean;
}) {
  return (
    <>
      <button type="button" className="pk-tab" data-on={tab === "stage" || undefined} onClick={() => onTab("stage")}>
        <Icon name="package" size={16} />
        落位预览
      </button>
      <button type="button" className="pk-tab" data-on={tab === "md" || undefined} onClick={() => onTab("md")}>
        <Icon name="file" size={16} />
        CHANGES.md
      </button>
      <button
        type="button"
        className="pk-tab"
        data-on={tab === "check" || undefined}
        onClick={() => onTab("check")}
      >
        <Icon name="database" size={16} />
        表结构核对
        {tablesMissing > 0 && (
          <span className="pk-pill" data-tone="bad">
            {tablesMissing} 表
          </span>
        )}
      </button>
      {showRecent && (
        <button type="button" className="pk-tab" data-on={tab === "recent" || undefined} onClick={() => onTab("recent")}>
          <Icon name="history" size={16} />
          最近发版
        </button>
      )}
    </>
  );
}
