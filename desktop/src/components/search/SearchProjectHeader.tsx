import { Icon } from "../ui/icon";

/**
 * 结果区的工程段头：工程名 + 工程根 + 命中数。
 *
 * 「全部工程」的每个工程段与「范围工程」范围的归属头共用它——两处是同一套信息
 * （名字、根、多少处），各画一份迟早对不上。`scope` = 这个工程是不是编译 /
 * SVN / 元数据范围所在：徽标跟树与说明行的措辞走，叫「范围」。
 */
export function SearchProjectHeader({
  project,
  root,
  hits,
  scope = false,
}: {
  project: string;
  root?: string;
  hits: number;
  scope?: boolean;
}) {
  return (
    <div className="sr-project flex items-center gap-1.5 border-b border-border bg-muted/40 px-3 py-1">
      <Icon name="folder" size={16} className="flex-shrink-0 text-muted-foreground" />
      <span className="truncate text-[12px] font-semibold">{project}</span>
      {root && (
        <span className="truncate text-[11px] text-muted-foreground" title={root}>
          {root}
        </span>
      )}
      {scope && (
        <span className="wb-project-badge" title="编译 / SVN / 元数据范围 = 这个工程">
          范围
        </span>
      )}
      <span className="ml-auto flex-shrink-0 text-[11px] text-muted-foreground">{hits} 处</span>
    </div>
  );
}
