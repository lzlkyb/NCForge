import { useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type Ref } from "react";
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
import { TableTransferActions, type TableTransfer } from "./TableTransferActions";
type Mode="copy"|"file";
interface DialogState {frame:TransferFrame;open:boolean;revision:number;seed?:TransferDialogSeed}
/** 顺序即菜单顺序；不做「最近使用置顶」，那会打乱已经形成的点击位置记忆。 */
const quickItems: readonly (readonly [QuickCopyFormat, string])[] = [
  ["tsv", "TSV · 贴到 Excel / WPS"], ["csv", "CSV"], ["json", "JSON"], ["markdown", "Markdown 表格"],
  ["html", "HTML 表格"], ["insert", "SQL · INSERT"], ["where", "SQL · IN 条件（单列）"],
];
/** 置灰时必须说清为什么，否则用户会以为功能坏了。 */
const quickReason: Partial<Record<QuickCopyFormat, string>> = { where: "需选 1 列", insert: "需目标表" };

export interface ResultTransferApi { copyAs: (frame: TransferFrame) => void }
export function ResultTransfer({ frame, edits, tableTransfer, renderControls, apiRef }: { frame: TransferFrame; edits?: ReadonlyMap<string, Cell>; tableTransfer?: TableTransfer; renderControls?: (controls: ReactNode) => ReactNode; apiRef?: Ref<ResultTransferApi> }) {
  const [ui, setUi] = useState<{busy:boolean;menu:{x:number;y:number;items:ContextMenuItem[]}|null;dialogs:Partial<Record<Mode,DialogState>>}>({busy:false,menu:null,dialogs:{}});
  useLayoutEffect(() => { setUi(s => s.menu ? { ...s, menu: null } : s); }, [frame.data.rows, frame.data.columns, frame.order, frame.visible, frame.selection, edits]);
  // 偏好只给格式菜单打勾；普通复制始终与网格 Ctrl+C 一致。
  const preferred = useSyncExternalStore(subscribeQuickCopyFormat, readQuickCopyFormat, readQuickCopyFormat);
  const lastFileFormat = useSyncExternalStore(subscribeQuickCopyFormat, readLastFileFormat, readLastFileFormat);
  const lock = useRef(false), job = useTransferJob(transferJobKey(frame.source));
  const selected = !!frame.selection, enabled = !!frame.visible.length;
  const bounds = selectionBounds(frame.order, frame.visible, frame.selection);
  const rows = selected ? bounds ? bounds.rowEnd - bounds.rowStart + 1 : 0 : frame.order.length;
  const columns = selectionIndices(frame).length;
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
  useImperativeHandle(apiRef, () => ({ copyAs: target => activate("copy", { frame: freezeTransferFrame(target, edits), open: true, revision: (ui.dialogs.copy?.revision ?? 0) + 1 }) }));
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
      // Only successful explicit format choices update the menu preference.
      if (await quickCopyTransfer(frame, format, false, edits) && remember) rememberQuickCopyFormat(format);
    } finally { lock.current = false; setUi(s => ({ ...s, busy: false })); }
  };
  const menu = (x: number, y: number) => setUi(s => ({ ...s, menu: { x, y, items: [
    { label: `${selected ? "选区" : "当前筛选结果"} ${copySize} · 普通复制固定 TSV`, disabled: true, onSelect: () => undefined },
    { label: "带列名复制", onSelect: () => void quickCopyTransfer(frame, "tsv", false, edits, { header: true }) },
    ...quickItems.map(([format, label]) => ({ label, icon: "copy" as const, checked: format === preferred, hint: quickCopyUsable(frame, format) ? undefined : format === "insert" && frame.source.tableIssue ? frame.source.tableIssue : quickReason[format], disabled: !quickCopyUsable(frame, format), onSelect: () => void quick(format, true) })),
    { label: "高级复制…", icon: "sliders", separator: true, onSelect: () => open("copy") },
  ] } }));
  // 单格且格式为 TSV 时才走「取原始完整文本」的特例，其余情况提示里必须写清真实格式。
  const controls = <><div className="dbx-transfer-split"><button type="button" className="dbx-btn ghost" disabled={!enabled || ui.busy} title={`${copyLabel} ${copySize} · 当前值，文本 / TSV，不带列名，与 Ctrl+C 一致`} aria-label={`${copyLabel} ${copySize}`} onClick={() => void quick("tsv")}><Icon name={ui.busy ? "spinner" : "copy"} size={16} /><span className="dbx-transfer-action-label">{ui.busy ? "正在生成" : "复制"}</span><span className="dbx-transfer-format">TSV</span></button><button type="button" className="dbx-ibtn" aria-label="复制为" aria-expanded={!!ui.menu} disabled={ui.busy} onClick={e => { const r = e.currentTarget.getBoundingClientRect(); menu(r.left, r.bottom + 4); }}><Icon name="chevronDown" size={16} /></button></div>
    {tableTransfer ? <TableTransferActions {...tableTransfer} onResultExport={() => open("file")} /> : <button type="button" className="dbx-btn ghost" title={`选择当前选区、筛选后或已加载数据；重查原 SQL 需在窗口中明确选择 · 上次格式 ${transferFormatShort[lastFileFormat] ?? lastFileFormat.toUpperCase()}`} aria-label="导出当前结果" onClick={() => open("file")}><Icon name="download" size={16} /><span>导出结果…</span></button>}
    {job && <button type="button" className="dbx-transfer-job-link" aria-label="查看导出任务" onClick={() => open("file")} title={job.summary}>
      <Icon name={job.state === "running" ? "download" : job.state === "cancelling" ? "stop" : job.state === "success" ? "check" : "alertTriangle"} size={16} />
      <span>{transferLabel(job)}</span>
      {job.state === "running" && <OperationEtaById id={job.operationId}/>}
    </button>}
  </>;
  // 控件可以进入结果页头；输出窗口留在稳定组件下，切布局不会丢失已冻结的范围或任务。
  return <>{renderControls ? renderControls(controls) : controls}
    {ui.menu && <ContextMenu className="dbx-operation-menu" {...ui.menu} onClose={() => setUi(s => ({ ...s, menu: null }))} />}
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
