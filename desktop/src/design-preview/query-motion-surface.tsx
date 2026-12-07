import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../components/ui/icon";
import type { QueryMotionHost } from "./db-query-motion-host";
import { isQueryActive, type DemoRun } from "./query-motion-demo";

export type MotionSurface = { doc: Document; bridge: QueryMotionHost; head: HTMLElement; status: HTMLElement; body: HTMLElement; run: HTMLElement; stop: HTMLElement; footer: HTMLElement; previousTime: string };
type SurfaceProps = { surface: MotionSurface; run: DemoRun; onStop: () => void; onRun: () => void; onDetails: () => void };

function Elapsed({ run }: { run: DemoRun }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!isQueryActive(run.scene)) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const sync = () => { clearInterval(timer); setNow(Date.now()); if (!document.hidden) timer = setInterval(() => setNow(Date.now()), 1000); };
    sync(); document.addEventListener("visibilitychange", sync);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", sync); };
  }, [run.id, run.scene]);
  const seconds = Math.max(0, Math.floor(((run.endedAt ?? now) - run.startedAt) / 1000));
  return <span className="qmp-elapsed" aria-live="off">{seconds} 秒</span>;
}

export function QueryWeave() {
  return <svg className="qmp-weave" width="184" height="104" viewBox="0 0 184 104" fill="none" aria-hidden="true">
    <rect className="qmp-weave-frame" x="59" y="20" width="106" height="64" rx="5" />
    <path className="qmp-weave-guide" d="M59 36H165M59 52H165M59 68H165M93 20V84M129 20V84" />
    {[0, 1, 2, 3].map(row => <g className={`qmp-weave-row qmp-weave-row-${row}`} key={row}>
      <path d={`M10 52H29C44 52 42 ${28 + row * 16} 57 ${28 + row * 16}H71`} pathLength="1" className="qmp-weave-in" />
      <rect x="60" y={21 + row * 16} width="104" height="14" rx="2" className="qmp-weave-land" />
      <path d={`M68 ${28 + row * 16}H83M103 ${28 + row * 16}H119M139 ${28 + row * 16}H155`} className="qmp-weave-data" />
    </g>)}
  </svg>;
}

function CompletionMark() {
  return <svg className="qmp-completion-mark" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="m3 8 3.2 3.2L13 4.4" pathLength="1" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>;
}

function ScriptQueue() {
  return <div className="qmp-script">
    <div className="qmp-script-summary"><strong>正在执行第 3 条语句</strong><span>已处理 2 / 5 条</span></div>
    <ol aria-label="脚本执行顺序">{["查询采购组织", "查询供应商档案", "读取采购到货明细", "按业务组织汇总", "检查单据状态"].map((label, i) =>
      <li key={label} data-step={i < 2 ? "done" : i === 2 ? "active" : "queued"}>
        <Icon name={i < 2 ? "check" : i === 2 ? "activity" : "clock"} size={16} /><span>{label}</span>
        <small>{i < 2 ? "已完成" : i === 2 ? "等待数据库返回" : "等待执行"}</small>
        {i === 2 && <div className="qmp-track qmp-script-track" aria-hidden="true"><i /></div>}
      </li>)}
    </ol>
    <p>后续语句会在当前语句结束后继续执行。</p>
  </div>;
}

function EmptySurface({ run, onDetails, onRun }: Pick<SurfaceProps, "run" | "onDetails" | "onRun">) {
  if (run.scene === "script") return <div className="qmp-stage"><ScriptQueue /></div>;
  const active = isQueryActive(run.scene);
  const title = run.scene === "cancelling" ? "等待数据库停止确认" : run.scene === "cancelled" ? "本次查询已停止"
    : run.scene === "empty" ? "查询完成，没有匹配记录" : run.scene === "error" ? "本次查询未能完成" : "正在查询";
  return <div className="qmp-stage">
    <div className="qmp-await">
      {active && run.scene !== "cancelling" ? <QueryWeave /> : <div className="qmp-terminal-icon"><Icon name={run.scene === "empty" ? "search" : run.scene === "error" ? "alert" : "stop"} size={24} /></div>}
      <h2>{title}</h2>
      <p>{run.scene === "cancelling" ? "停止请求已发出，请等待实际执行结果。" : run.scene === "cancelled" ? "可以修改 SQL 后重新查询。"
        : run.scene === "empty" ? "试试调整筛选条件或日期范围。" : run.scene === "error" ? "连接中断，请确认连接状态后重试。" : <>等待数据库返回 <span aria-hidden="true">·</span> 已用 <Elapsed run={run} /></>}</p>
      <div className="qmp-query-source"><Icon name="database" size={16} /><span>NC 测试库</span><span aria-hidden="true">/</span><span>NC_TEST</span></div>
      <button type="button" className="qmp-text-button" onClick={active ? onDetails : onRun}>{active ? "查看本次查询" : "重新查询"}<Icon name="arrowRight" size={16} /></button>
    </div>
    {active && <span className="qmp-stage-note">可以继续编辑 SQL，或切换到其他标签</span>}
  </div>;
}

export function QueryMotionSurface({ surface, run, onStop, onRun, onDetails }: SurfaceProps) {
  const active = isQueryActive(run.scene);
  const stopping = run.scene === "cancelling";
  const title = stopping ? "停止确认中" : run.scene === "cancelled" ? "执行已停止" : run.scene === "error" ? "查询失败"
    : run.scene === "empty" ? "查询完成 · 0 行" : run.scene === "success" ? "查询完成 · 28 行" : run.scene === "script" ? "已处理 2 / 5 条" : "查询中";
  const icon = run.scene === "success" || run.scene === "empty" ? "check" : run.scene === "error" ? "alert" : stopping || run.scene === "cancelled" ? "stop" : "activity";
  return <>
    {createPortal(<div className="qmp-inline" data-state={run.scene}>
      {run.scene === "success" || run.scene === "empty" ? <CompletionMark key={run.id} /> : <Icon name={icon} size={16} />}<span role="status">{title}</span>
      <Elapsed run={run} /><button type="button" onClick={onDetails} aria-label="本次查询详情" title="本次查询详情"><Icon name="info" size={16} /></button>
    </div>, surface.status)}
    {createPortal(<div className="qmp-track qmp-edge-track" data-active={active && run.retained && !stopping && run.scene !== "script" || undefined} data-terminal={!active || undefined} key={run.id} aria-hidden="true"><i /></div>, surface.head)}
    {!run.retained && createPortal(<EmptySurface run={run} onRun={onRun} onDetails={onDetails} />, surface.body, String(run.id))}
    {run.retained && run.scene === "error" && createPortal(
      <div className="qmp-context-note" data-state={run.scene}>
        <Icon name="alert" size={16} />
        <span>本次查询失败：连接中断。下方保留上次结果。</span>
        <button type="button" className="qmp-text-button" onClick={onRun}>重试</button>
      </div>, surface.body)}
    {createPortal(<button type="button" className="dbx-btn pri dbx-run-action qmp-native-run" disabled={active} onClick={onRun}><Icon name="play" size={16} /><span>{active ? "查询中" : "执行"}</span></button>, surface.run)}
    {active && createPortal(<button type="button" className="dbx-btn ghost qmp-native-stop" onClick={onStop} disabled={stopping} aria-busy={stopping}><Icon name="stop" size={16} />{stopping ? "确认中" : "停止"}</button>, surface.stop)}
    {run.retained && createPortal(<span className="qmp-result-age" data-state={run.scene}>{active || run.scene === "error" || run.scene === "cancelled" ? `上次结果 · ${surface.previousTime}` : "本次结果 · 28 行"}</span>, surface.footer)}
  </>;
}
