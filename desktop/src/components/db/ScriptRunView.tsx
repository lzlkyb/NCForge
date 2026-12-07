import { useMemo, useState } from "react";
import { Icon } from "../ui/icon";
import { DbQueryQueue } from "./DbQueryMotion";
import { thousands } from "../../lib/db";
import type { SqlBatch, SqlTab } from "../../lib/dbStore";
import {
  commitLabel, detailSteps, failuresOf, foldedResults, msText, ON_ERROR_LABEL,
  rateText, rollbackScope, scriptTabResults, summarize, stepTone, SLOW_MS,
} from "../../lib/scriptRun";
import { toast } from "../ui/toast";
import { downloadText } from "../../lib/resultExport";
import { failuresToSql } from "../../lib/scriptReplay";
import { ScriptRunSettings } from "./ScriptRunSettings";
import "../../db-script-run.css";

/**
 * 脚本回执：一张页替代 N 个结果页签。
 *
 * 三层信息，从上往下越来越细：进度与计数（一屏能看完）→ 失败表（能动手）→
 * 明细（找慢语句）。明细有几千行，只渲染可见的那十几行。
 */
export function ScriptRunView({ tab, batch, onLocate, onOpenResult }: {
  tab: SqlTab;
  batch: SqlBatch;
  onLocate?: (line: number) => void;
  onOpenResult?: (resultId: string) => void;
}) {
  const [showAllFailures, setShowAllFailures] = useState(false);
  const summary = summarize(batch);
  const failures = useMemo(() => failuresOf(batch), [batch]);
  const scope = useMemo(() => rollbackScope(batch), [batch]);
  const selects = useMemo(() => scriptTabResults(tab.results), [tab.results]);
  const folded = useMemo(() => foldedResults(tab.results), [tab.results]);
  const col = batch.activeIndex ? batch.statements[batch.activeIndex - 1] : undefined;
  const state = batch.status;
  const statusText = summary.running
    ? `执行中 · 已用 ${msText(summary.ms)}`
    : state === "stopped" ? `已停止 · 执行了 ${thousands(summary.done)} / ${thousands(summary.total)} 条`
      : state === "failed" ? `执行结束 · 有 ${thousands(summary.failed)} 条失败 · ${msText(summary.ms)}`
        : `脚本执行完成 · ${msText(summary.ms)}`;

  return <div className="dbsr">
    <div className="dbsr-head">
      <div className="dbsr-statusline">
        <Icon name={summary.running ? "activity" : state === "done" ? "check" : state === "failed" ? "alert" : "stop"} size={16} />
        <span className="dbsr-status" role="status" aria-live="polite">{statusText}</span>
        <span className="dbsr-meta">{rateText(summary.rate)}{summary.slowest > 0 && ` · 最慢一条 ${msText(summary.slowest)}`}</span>
        <ScriptRunSettings tab={tab} running={summary.running} />
      </div>
      <div className="dbsr-track" role="progressbar" aria-label="脚本进度" aria-valuemin={0} aria-valuemax={summary.total}
        aria-valuenow={summary.done} aria-valuetext={`已执行 ${summary.done} / ${summary.total} 条`}>
        <i style={{ width: `${summary.total ? Math.min(100, (summary.done / summary.total) * 100) : 0}%` }} />
      </div>
      {col && (
        <div className="dbsr-current">
          <span className="k">当前第 {thousands(col.index)} 条 · 第 {thousands(col.startLine)} 行</span>
          <code>{firstLine(col.sql)}</code>
        </div>
      )}
    </div>

    {summary.running && <DbQueryQueue batch={batch} />}
    <div className="dbsr-cards">
      <Card label="总条数" value={thousands(summary.total)} note={`${rateText(summary.rate)}`} />
      <Card label="成功" value={thousands(summary.ok)} note={scope.ddl > 0 ? `含 ${thousands(scope.ddl)} 条 DDL` : undefined} />
      <Card label="失败" value={thousands(summary.failed)} tone={summary.failed > 0 ? "bad" : undefined}
        note={failures.length ? "见下表，可导出" : undefined} />
      <Card label="跳过" value={thousands(summary.skipped)} note={summary.skipped ? "没跑到" : "无"} />
      <Card label="耗时" value={msText(summary.ms)} note={commitLabel(batch.script?.commitEvery ?? 0)} />
    </div>

    {summary.failed > 0 && (
      <section className="dbsr-fail" aria-label="失败语句">
        <div className="dbsr-secthead">
          <span className="t">失败 {thousands(summary.failed)} 条</span>
          <span className="dbx-sp" />
          <button type="button" className="dbx-btn" onClick={() => {
            const sql = failuresToSql(failures, tab.title || "脚本");
            downloadText(`${(tab.title || "script").replace(/\.sql$/i, "")}-失败语句.sql`, sql, "text/plain", false);
            toast(`已导出 ${failures.length} 条失败语句`, "success");
          }}>导出失败语句</button>
        </div>
        <table className="dbsr-table">
          <colgroup><col style={{ width: 56 }} /><col style={{ width: 60 }} /><col style={{ width: 300 }} /><col /><col style={{ width: 48 }} /></colgroup>
          <thead><tr><th>条</th><th>行</th><th>错误</th><th>语句</th><th /></tr></thead>
          <tbody>
            {(showAllFailures ? failures : failures.slice(0, 4)).map((f) => (
              <tr key={f.index}>
                <td className="num">{thousands(f.index)}</td>
                <td className="num">{thousands(f.line)}</td>
                <td className="err" title={f.error}>{oneLine(f.error)}</td>
                <td className="sql"><code title={f.text}>{oneLine(f.text)}</code></td>
                <td className="act">{onLocate && <button type="button" className="dbx-lk" onClick={() => onLocate(f.line)}>定位</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {failures.length > 4 && (
          <div className="dbsr-more">
            <span>显示 {showAllFailures ? failures.length : 4} / {failures.length} 条</span>
            <button type="button" className="dbx-lk" onClick={() => setShowAllFailures(!showAllFailures)}>
              {showAllFailures ? "收起" : "展开全部"}
            </button>
          </div>
        )}
      </section>
    )}

    <ScriptSteps batch={batch} onLocate={onLocate} />

    {(selects.length > 0 || folded.length > 0) && (
      <section className="dbsr-selects" aria-label="查询结果">
        <div className="dbsr-secthead"><span className="t">查询结果</span>
          <span className="dbsr-meta">前 {selects.length} 个可点开{folded.length > 0 && `，其余 ${folded.length} 个折叠`}</span>
        </div>
        {selects.map((r) => (
          <div key={r.id} className="dbsr-sel">
            <span className="num">第 {thousands(r.index)} 条</span>
            <span>返回 {thousands(r.rows.length)} 行{r.hasMore && "+"} · {msText(r.ms)}</span>
            {onOpenResult && <button type="button" className="dbx-lk" onClick={() => onOpenResult(r.id)}>查看</button>}
          </div>
        ))}
        {folded.length > 0 && <div className="dbsr-more">
          <span>另有 {folded.length} 个查询结果已折叠（不占页签）</span>
          {onOpenResult && <button type="button" className="dbx-lk" onClick={() => onOpenResult(folded[0].id)}>看第一个</button>}
        </div>}
      </section>
    )}

    {batch.script?.onError === "rollback" && <div className="dbsr-note">
      出错策略「{ON_ERROR_LABEL.rollback}」：可回滚 {thousands(scope.dml)} 条 DML
      {scope.ddl > 0 && `，${thousands(scope.ddl)} 条 DDL 已隐式提交撤不回来`}。
    </div>}
    {batch.script?.onError === "ignore" && <div className="dbsr-note">
      出错策略「{ON_ERROR_LABEL.ignore}」：失败的语句记在上表，后面的语句继续执行。
    </div>}
  </div>;
}

function Card({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: "bad" }) {
  return <div className="dbsr-card" data-tone={tone}>
    <span className="lab">{label}</span>
    <span className="val">{value}</span>
    {note && <span className="note">{note}</span>}
  </div>;
}

/** 明细：全量保留每条耗时，但只有可见的十几行在 DOM 里。 */
function ScriptSteps({ batch, onLocate }: { batch: SqlBatch; onLocate?: (line: number) => void }) {
  const [mode, setMode] = useState<"abnormal" | "all">("abnormal");
  const [offset, setOffset] = useState(0);
  const [view, setView] = useState(15);
  const steps = useMemo(() => detailSteps(batch, mode), [batch, mode]);
  if (!batch.script?.steps.length) return null;
  const start = Math.min(offset, Math.max(0, steps.length - view));
  const shown = steps.slice(start, start + view);
  return <section className="dbsr-detail" aria-label="脚本明细">
    <div className="dbsr-secthead">
      <span className="t">明细</span>
      <div className="dbsr-seg" role="group" aria-label="明细范围">
        <button type="button" aria-pressed={mode === "abnormal"} onClick={() => { setMode("abnormal"); setOffset(0); }}>异常</button>
        <button type="button" aria-pressed={mode === "all"} onClick={() => { setMode("all"); setOffset(0); }}>全部</button>
      </div>
      <span className="dbx-sp" />
      <span className="dbsr-meta">{mode === "abnormal" ? `失败与 >${SLOW_MS}ms 的慢语句 · ${steps.length} 条` : `共 ${steps.length} 条`}</span>
    </div>
    <div className="dbsr-rows" onScroll={(event) => {
      const el = event.currentTarget;
      setView(Math.max(1, Math.ceil(el.clientHeight / ROW) + 2));
      setOffset(Math.floor(el.scrollTop / ROW));
    }}>
      <div style={{ height: steps.length * ROW, position: "relative" }}>
        {shown.map((step, i) => {
          const stmt = batch.statements[step.index - 1];
          const tone = stepTone(step);
          return <div key={step.index} className="dbsr-row" data-tone={tone ?? undefined}
            style={{ position: "absolute", top: (start + i) * ROW, left: 0, right: 0 }}
            tabIndex={0} role="button"
            title={stmt?.sql}
            onKeyDown={(event) => { if (event.key === "Enter" && onLocate) onLocate(stmt?.startLine ?? 1); }}
            onClick={() => onLocate?.(stmt?.startLine ?? 1)}>
            <span className="num">{thousands(step.index)}</span>
            <code>{oneLine(stmt?.sql ?? "")}</code>
            <span className="ms">{msText(step.ms)}</span>
            {tone && <span className="flag">{tone === "bad" ? "失败" : "慢"}</span>}
          </div>;
        })}
      </div>
    </div>
  </section>;
}

/** 明细行高：与 `db-script-run.css` 的 `.dbsr-row` 一致（虚拟滚动按它算位置）。 */
const ROW = 26;

const firstLine = (sql: string) => sql.trim().split("\n")[0] ?? "";
const oneLine = (sql: string) => sql.replace(/\s+/g, " ").trim();
