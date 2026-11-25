import { Button } from "../ui/button";
import type { ReplaceOutcome } from "../../lib/search";

/**
 * 替换结果汇总（`ReplaceBar` 的 done 阶段，2026-11-25 从 ReplaceBar 拆出：行数红线）。
 *
 * 拆的是纯搬运，DOM 与文案逐字未动——ReplaceBar 留着「工具条 + 确认框外壳 + 阶段
 * 切换」，这块是「改完了发生了什么」的汇总，本来就是另一回事。
 *
 * v2（0.6.0）多工程：汇总按工程分段。SVN 还原是按 wc 做的，「一共改了多少」说不出
 * 「改了哪个工程」，所以逐工程列出，并明示还原要按各自的 wc 分别做。
 */
export function ReplaceDoneSummary({
  outcome,
  multiProject,
  onClose,
  onReSearch,
}: {
  outcome: ReplaceOutcome;
  multiProject: boolean;
  onClose: () => void;
  onReSearch: () => void;
}) {
  return (
    <>
      <p className="mt-2 text-sm">
        改写 <b>{outcome.filesChanged}</b> 个文件、共
        <b>{outcome.replacements}</b> 处
        （扫描 {outcome.filesScanned} 个文件，
        {(outcome.elapsedMs / 1000).toFixed(1)}s）。
      </p>
      {multiProject && (outcome.projects?.length ?? 0) > 1 && (
        <div className="mt-2 max-h-28 overflow-auto rounded-lg border border-border px-3 py-2 text-[12px]">
          {outcome.projects!.filter((p) => p.filesChanged > 0).map((p) => (
            <div key={`${p.root}\u0000${p.project}`} className="flex items-center gap-2 py-0.5">
              <span className="font-semibold">{p.project}</span>
              <span className="ml-auto text-muted-foreground">{p.filesChanged} 个文件 · {p.replacements} 处</span>
            </div>
          ))}
          <div className="pt-1 text-[11px] text-muted-foreground">还原时按各自的 wc 分别做。</div>
        </div>
      )}
      {outcome.skippedUnsafe > 0 && (
        <p className="mt-1.5 text-[12px] text-warning-ink">
          跳过 {outcome.skippedUnsafe} 个文件：混合换行或编码无法无损往返，
          没有硬改。需要改这些文件请手动处理。
        </p>
      )}
      {outcome.truncated && (
        <p className="mt-1.5 text-[12px] text-warning-ink">
          到了时间预算提前停了：没改到的文件不代表没有匹配，请重新搜索确认。
        </p>
      )}
      {outcome.errors.length > 0 && (
        <div className="mt-2 max-h-28 overflow-auto rounded-lg border border-destructive/30 px-3 py-2 text-[11.5px] leading-relaxed">
          {outcome.errors.map((e) => (
            <div key={e} className="break-all">
              {e}
            </div>
          ))}
        </div>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="outline" size="sm" onClick={onClose}>
          完成
        </Button>
        <Button
          size="sm"
          onClick={() => {
            onClose();
            onReSearch();
          }}
        >
          重新搜索
        </Button>
      </div>
    </>
  );
}
