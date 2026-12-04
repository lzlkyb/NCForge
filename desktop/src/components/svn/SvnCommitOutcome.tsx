import { Icon } from "../ui/icon";
import { acknowledgeSvnUnknown, useSvnDraft } from "../../lib/svnDraft";

/** 成功回执收进审查工具条：留下版本号与跳转，不再为一次已完成的提交常驻一整行。 */
export function SvnCommitChip({ root, onHistory }: { root: string; onHistory: (revision?: number) => void }) {
  const draft = useSvnDraft(root);
  if (draft.unknown || !draft.lastCommit) return null;
  return <button type="button" className="vc-chip vc-status-chip" data-tone="ok"
    title={`已提交 r${draft.lastCommit.revision} · ${draft.lastCommit.count} 个文件：${draft.lastCommit.message} · 点击查看历史`}
    onClick={() => onHistory(draft.lastCommit?.revision)}><Icon name="check" size={16} />已提交 r{draft.lastCommit.revision}</button>;
}

/** 只有「提交结果待确认」才保留整行：它要求用户做决定，属于阻断态。 */
export function SvnCommitOutcome({ root, onHistory, onRefresh }: { root: string; onHistory: (revision?: number) => void; onRefresh: () => void }) {
  const draft = useSvnDraft(root);
  if (!draft.unknown) return null;
  return <div className="vc-outcome" role="status" data-tone="warn"><Icon name="alertTriangle" size={16} /><div><b>提交结果待确认</b><p>服务器可能已接收提交。先查看历史并核实文件，确认前不会再次提交。</p><div className="vc-outcome-actions"><button type="button" className="vc-btn" onClick={() => onHistory()}>查看服务器历史</button><button type="button" className="vc-btn" onClick={() => acknowledgeSvnUnknown(root)}>我已核实，解除待确认</button><button type="button" className="vc-btn" onClick={onRefresh}>刷新清单</button></div></div></div>;
}
