import { useRef, useState, useSyncExternalStore } from "react";
import "../../db-transfer.css";
import "../../db-transfer-workbench.css";
import { Icon } from "../ui/icon";
import { ContextMenu, type ContextMenuItem } from "../workspace/ContextMenu";
import { freezeTransferFrame, selectionIndices, type TransferFrame } from "../../lib/resultTransferContext";
import { selectionBounds } from "../../lib/gridViewport";
import { quickCopyTransfer, quickCopyUsable } from "../../lib/resultTransferQuick";
import { readLastFileFormat, readQuickCopyFormat, rememberQuickCopyFormat, subscribeQuickCopyFormat, transferFormatShort, type QuickCopyFormat } from "../../lib/resultTransferPresets";
import { clearTransferJob, transferJobKey, useTransferJob } from "../../lib/resultTransferJobs";
import type { Cell } from "../../lib/dbApi";
import { ResultTransferDialog } from "./ResultTransferDialog";
import type { TransferDialogSeed } from "../../hooks/useResultTransferDialog";
import { OperationEtaById } from "../ui/OperationEta";
type Mode="copy"|"file";
interface DialogState {frame:TransferFrame;open:boolean;revision:number;seed?:TransferDialogSeed}
/** 顺序即菜单顺序；不做「最近使用置顶」，那会打乱已经形成的点击位置记忆。 */
const quickItems: readonly (readonly [QuickCopyFormat, string])[] = [
  ["tsv", "TSV · 贴到 Excel / WPS"], ["csv", "CSV"], ["json", "JSON"], ["markdown", "Markdown 表格"],
  ["html", "HTML 表格"], ["insert", "SQL · INSERT"], ["where", "SQL · IN 条件（单列）"],
];
const quickTitle: Record<QuickCopyFormat, string> = { tsv: "TSV", csv: "CSV", json: "JSON", markdown: "Markdown", html: "HTML", insert: "SQL · INSERT", where: "SQL · IN 条件" };
/** 按钮上放得下的短码；完整名仍留在 title 和菜单里。 */
const quickShort: Record<QuickCopyFormat, string> = { tsv: "TSV", csv: "CSV", json: "JSON", markdown: "MD", html: "HTML", insert: "INSERT", where: "IN" };
/** 置灰时必须说清为什么，否则用户会以为功能坏了。 */
const quickReason: Partial<Record<QuickCopyFormat, string>> = { where: "需选 1 列", insert: "需目标表" };

export function ResultTransfer({ frame, edits }: { frame: TransferFrame; edits?: ReadonlyMap<string, Cell> }) {
  const [ui, setUi] = useState<{busy:boolean;menu:{x:number;y:number;items:ContextMenuItem[]}|null;dialogs:Partial<Record<Mode,DialogState>>}>({busy:false,menu:null,dialogs:{}});
  // 主按钮按「上次选的格式」执行；此刻用不了（where 多列、insert 没有目标表）就临时回退 TSV，
  // 但不改写偏好，否则一次无关的选区就会把用户习惯抹掉。
  const preferred = useSyncExternalStore(subscribeQuickCopyFormat, readQuickCopyFormat, readQuickCopyFormat);
  const lastFileFormat = useSyncExternalStore(subscribeQuickCopyFormat, readLastFileFormat, readLastFileFormat);
  const lock = useRef(false), job = useTransferJob(transferJobKey(frame.source));
  const selected = !!frame.selection, enabled = !!frame.visible.length;
  const bounds = selectionBounds(frame.order, frame.visible, frame.selection);
  const rows = selected ? bounds ? bounds.rowEnd - bounds.rowStart + 1 : 0 : frame.order.length;
  const columns = selectionIndices(frame).length;
  const primaryFormat: QuickCopyFormat = quickCopyUsable(frame, preferred) ? preferred : "tsv";
  const fallback = primaryFormat !== preferred;
  const formatTip = fallback
    ? `${quickTitle[preferred]} 在当前选区不可用，临时改用 ${quickTitle[primaryFormat]}；偏好仍是 ${quickTitle[preferred]}`
    : `主按钮按 ${quickTitle[primaryFormat]} 复制`;
  const copyLabel = selected ? "复制选区" : "复制当前结果", copySize = `${rows} 行 × ${columns} 列`;
  const activate = (mode:Mode, chosen:DialogState) => {
    const other=mode==="copy" ? "file" : "copy";
    setUi(s=>{const peer=s.dialogs[other];return {...s,menu:null,dialogs:{...s.dialogs,[other]:peer ? {...peer,open:false} : undefined,[mode]:chosen}};});
  };
  const open = (mode:Mode) => {
    const stored=ui.dialogs[mode];
    const recovered=mode==="file" && job?.retry ? {...job.retry,open:true,revision:1} : undefined;
    activate(mode,mode==="file" && job && (stored || recovered) ? {...(stored || recovered)!,open:true} : {frame:freezeTransferFrame(frame,edits),open:true,revision:(stored?.revision ?? 0)+1});
  };
  const fileFromCopy = (seed:TransferDialogSeed) => {
    const stored=ui.dialogs.file;
    if(job && ["running","cancelling"].includes(job.state) && stored){activate("file",{...stored,open:true});return;}
    clearTransferJob(transferJobKey(frame.source));
    activate("file",{frame:ui.dialogs.copy?.frame ?? freezeTransferFrame(frame,edits),open:true,revision:(stored?.revision ?? 0)+1,seed});
  };
  const quick = async (format: QuickCopyFormat, remember = false) => {
    if (lock.current) return;
    lock.current = true; setUi(s => ({ ...s, busy: true }));
    try {
      // 只有真的复制成功才改偏好：被校验或剪贴板拒绝的格式记下来，下次主按钮就会一直撞同一个错。
      if (await quickCopyTransfer(frame, format, false, edits) && remember) rememberQuickCopyFormat(format);
    } finally { lock.current = false; setUi(s => ({ ...s, busy: false })); }
  };
  const menu = (x: number, y: number) => setUi(s => ({ ...s, menu: { x, y, items: [
    { label: `${selected ? "选区" : "当前筛选结果"} ${copySize} · 主按钮 ${quickShort[primaryFormat]}${fallback ? " ↩" : ""}`, disabled: true, onSelect: () => undefined },
    ...quickItems.map(([format, label]) => ({ label, icon: "copy" as const, checked: format === preferred, hint: quickCopyUsable(frame, format) ? undefined : format === "insert" && frame.source.tableIssue ? frame.source.tableIssue : quickReason[format], disabled: !quickCopyUsable(frame, format), onSelect: () => void quick(format, true) })),
    { label: "高级复制…", icon: "sliders", separator: true, onSelect: () => open("copy") },
  ] } }));
  // 单格且格式为 TSV 时才走「取原始完整文本」的特例，其余情况提示里必须写清真实格式。
  const hint = selected && rows === 1 && columns === 1 && primaryFormat === "tsv" ? "单格复制原始值" : quickTitle[primaryFormat];
  return <><div className="dbx-transfer-split"><button type="button" className="dbx-btn ghost" disabled={!enabled || ui.busy} title={`${copyLabel} ${copySize} · ${hint}（${formatTip}）`} aria-label={`${copyLabel} ${copySize}`} onClick={() => void quick(primaryFormat)}><Icon name={ui.busy ? "spinner" : "copy"} size={16} /><span className="dbx-transfer-action-label">{ui.busy ? "正在生成" : "复制"}</span><span className="dbx-transfer-format" data-fallback={fallback || undefined} title={formatTip}>{quickShort[primaryFormat]}{fallback ? " ↩" : ""}</span></button><button type="button" className="dbx-ibtn" aria-label="复制为" aria-expanded={!!ui.menu} disabled={ui.busy} onClick={e => { const r = e.currentTarget.getBoundingClientRect(); menu(r.left, r.bottom + 4); }}><Icon name="chevronDown" size={16} /></button></div><button type="button" className="dbx-btn ghost" title={`选择格式、范围与原生保存位置 · 上次按 ${transferFormatShort[lastFileFormat] ?? lastFileFormat.toUpperCase()} 导出`} aria-label="导出" onClick={() => open("file")}><Icon name="download" size={16} /><span className="dbx-transfer-action-label">导出…</span><span className="dbx-transfer-format" title={`上次导出格式：${transferFormatShort[lastFileFormat] ?? lastFileFormat.toUpperCase()}`}>{transferFormatShort[lastFileFormat] ?? lastFileFormat.toUpperCase()}</span></button>
    {job && <button type="button" className="dbx-transfer-job-link" aria-label="查看导出任务" onClick={() => open("file")} title={job.summary}>
      <Icon name={job.state === "running" ? "download" : job.state === "cancelling" ? "stop" : job.state === "success" ? "check" : "alertTriangle"} size={16} />
      <span>{transferLabel(job)}</span>
      {job.state === "running" && <OperationEtaById id={job.operationId}/>}
    </button>}
    {ui.menu && <ContextMenu {...ui.menu} onClose={() => setUi(s => ({ ...s, menu: null }))} />}
    {(["copy","file"] as const).map(mode=>{const dialog=ui.dialogs[mode];return dialog && <ResultTransferDialog key={`${mode}:${dialog.revision}`} {...dialog} mode={mode} onClose={()=>setUi(s=>({...s,dialogs:{...s.dialogs,[mode]:s.dialogs[mode] ? {...s.dialogs[mode]!,open:false} : undefined}}))} onFile={fileFromCopy} />;})}
  </>;
}

function transferLabel(job: NonNullable<ReturnType<typeof useTransferJob>>) {
  if (job.state !== "running") return { cancelling: "正在停止", partial: "部分结果", failed: "导出失败", cancelled: "已取消", success: "已保存" }[job.state];
  const p = job.progress;
  if (p.phase === "finalizing") return "正在完成文件";
  if (p.phase === "preparing") return "准备导出";
  return p.totalRows && p.totalRows > 0 ? `导出 ${Math.min(100, Math.floor(p.rows / p.totalRows * 100))}%` : `已处理 ${p.rows.toLocaleString()} 行`;
}
