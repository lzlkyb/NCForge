import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { subscribeOperations } from "../../lib/operations";
import { useDevelopmentFlow } from "../../hooks/useDevelopmentFlow";
import { developmentControlsBusy, openDevelopmentTask } from "../../lib/developmentFlowSession";
import type { DevelopmentOptions } from "../../lib/developmentFlow";
import { registerCommands } from "../../lib/commandRegistry";
import { Dialog, DialogHeader, DialogTitle } from "../ui/dialog";
import { Icon } from "../ui/icon";
import "../../development-flow.css";

interface Props { showConfiguration?: boolean; onChanged?: () => void; compileAll?: (root?: string | null) => Promise<boolean>; disabled?: boolean; placement?: "panel" | "editor"; }
/** 代码工具栏与服务标签行共用入口，执行仍由会话持有。 */
export function DevelopmentFlowControl({ onChanged, compileAll, disabled = false, placement = "panel", showConfiguration = true }: Props) {
  const flow = useDevelopmentFlow(onChanged, compileAll);
  // 只在入口限制变化时更新，后台下载等无关任务的进度不应重绘开发控件。
  const controlsBusy = useSyncExternalStore(subscribeOperations, developmentControlsBusy, () => false);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DevelopmentOptions>(flow.config);
  const [error, setError] = useState("");
  const locked = disabled || !flow.root || flow.running || controlsBusy;
  const edit = () => { setDraft({ ...flow.config }); setError(""); setOpen(true); };
  const latest = useRef({ flow, locked, edit }); latest.current = { flow, locked, edit };
  useEffect(() => {
    if (placement !== "editor") return;
    return registerCommands([
      { id: "development.start", title: "开始开发（按配置准备并启动服务）", enabled: () => !latest.current.locked, run: () => { void latest.current.flow.start(); } },
      { id: "development.configure", title: "配置开始开发流程", enabled: () => !!latest.current.flow.root && !latest.current.flow.running, run: () => latest.current.edit() },
    ]);
  }, [placement]);
  const change = (field: keyof DevelopmentOptions, checked: boolean) => setDraft((old) => ({ ...old, [field]: checked, ...(field === "debug" && !checked ? { autoAttach: false } : {}) }));
  const save = (start: boolean) => {
    try { flow.save(draft); setError(""); setOpen(false); if (start) void flow.start(draft); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const title = !flow.root ? "先打开工程" : flow.running ? flow.snapshot.phase : locked ? "等待当前操作完成" : "按配置编译、投送并启动服务；已运行的服务按当前参数复用";
  return <div className="development-control" data-placement={placement} data-running={flow.running || undefined}>
    <button type="button" className={"sv-btn development-start " + (placement === "editor" && !flow.running ? "sv-btn-primary" : "")} disabled={locked && !flow.running} title={title} onClick={() => { if (flow.running) openDevelopmentTask(); else void flow.start(); }}>
      <Icon name={flow.running ? "spinner" : "play"} size={16} className={flow.running ? "animate-spin" : ""} />
      {flow.running ? flow.snapshot.state === "cancelling" ? "取消中…" : "开发中…" : "开始开发"}
    </button>
    {locked && !flow.running && placement === "panel" && <span className="text-xs text-muted-foreground">{title}</span>}
    {showConfiguration && <button type="button" className="sv-icon-btn" aria-label="配置开始开发流程" title="配置开始开发流程" disabled={!flow.root || flow.running} onClick={edit}><Icon name="settings" size={16} /></button>}
    <Dialog open={open} onClose={() => setOpen(false)} ariaLabel="开始开发流程设置">
      <DialogHeader><DialogTitle>开始开发</DialogTitle><button type="button" className="sv-icon-btn" aria-label="关闭开发流程设置" onClick={() => setOpen(false)}><Icon name="close" size={16} /></button></DialogHeader>
      <p className="development-note">按顺序完成准备与启动，失败或取消时停止后续步骤。</p>
      <div className="development-steps">
        <label><input type="checkbox" checked={draft.compile} onChange={(e) => change("compile", e.target.checked)} /><span>编译工程</span><small>可选 · 读取磁盘版本</small></label>
        <label><input type="checkbox" checked={draft.deploy} onChange={(e) => change("deploy", e.target.checked)} /><span>投送元数据</span><small>可选 · 本流程只投送一次</small></label>
        <div><Icon name="server" size={16} /><span>启动或复用中间件</span></div>
        {draft.client && <div><Icon name="plug" size={16} /><span>等待客户端实际连接目标可达</span></div>}
        <label><input type="checkbox" checked={draft.client} onChange={(e) => change("client", e.target.checked)} /><span>启动客户端</span></label>
      </div>
      <label className="development-option"><input type="checkbox" checked={draft.debug} onChange={(e) => change("debug", e.target.checked)} /><span>下次启动带调试</span></label>
      {flow.debugFromConfigs.length > 0 && <p className="development-note">已选启动配置 {flow.debugFromConfigs.join("、")}：本次会带 JDWP 启动（与上方勾选叠加，不写回配置）。</p>}
      {flow.staleConfig && <p className="development-error" role="alert">原先选中的启动配置已不存在（可能被删除，或换了工作区），本次按默认参数启动。</p>}
      <label className="development-option"><input type="checkbox" checked={draft.autoAttach} disabled={!draft.debug} onChange={(e) => change("autoAttach", e.target.checked)} /><span>启动完成后自动附加调试器</span></label>
      <p className="development-note">已运行的服务保留当前参数。取消会停止本流程尚未完成的新启动，原有运行服务保留。编译前请先保存文件。</p>
      {error && <p className="development-error" role="alert">{error}</p>}
      <div className="development-dialog-actions"><button type="button" className="sv-btn" onClick={() => save(false)}>保存设置</button><button type="button" className="sv-btn sv-btn-primary" disabled={locked} onClick={() => save(true)}><Icon name="play" size={16} />保存并开始</button></div>
    </Dialog>
  </div>;
}
