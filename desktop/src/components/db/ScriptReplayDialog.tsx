import { useRef, useState } from "react";
import "../../db-console.css";
import { Modal } from "../ui/Modal";
import { Icon } from "../ui/icon";
import { toast } from "../ui/toast";
import { downloadText } from "../../lib/resultExport";
import { connOf, rtOf, type SqlTab } from "../../lib/dbStore";
import { dbSourceOf, ENV_LABEL } from "../../lib/dbApi";
import { isWrite } from "../../lib/sqlSplit";
import { failuresToSql, useScriptReplay } from "../../lib/scriptReplay";
import { ScriptRunSettings } from "./ScriptRunSettings";
import { canParameterizeQuery, canReviewQuery, queryParameters } from "../../lib/sqlQueryParameters";
import { connectionKey } from "../../lib/dbResultContext";
import { reviewFingerprint, type QueryReviewSource } from "../../lib/dbQueryReview";
import { QueryReviewDialog } from "./QueryReviewDialog";
import { SaveQueryTemplate } from "./SqlParameterDialog";

const fmtSize = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

const firstLine = (sql: string) => sql.split("\n").find((l) => l.trim() !== "")?.trim() ?? "";

/**
 * 回放 `.sql` 文件：读文件（UTF-8 / GBK）→ 切语句 → 在当前标签的会话里逐条执行。
 *
 * 为什么不把脚本读进编辑器再点「执行脚本」：编辑器只有一个页签，几百上千行的迁移
 * 脚本会把正在调的东西顶掉；而且现场脚本多是 GBK，编辑器里直接粘会乱码。
 * 这里读文件、定编码、切分都在前端完成，执行仍走 `runStatements`（生产库确认、
 * 事务状态、出错定位都与「执行脚本」同一套规则）。
 *
 * 出错怎么办 / 什么时候提交 / 结果长什么样：不在这里另设一套，直接用「脚本执行设置」
 * （`ScriptRunSettings`，按连接记住）。以前这里只有一个「出错后继续」勾选框，勾了
 * 就永远回滚不了，也跟编辑器里的策略各说各话。
 */
export function ScriptReplayDialog({ tab, onClose }: { tab: SqlTab; onClose: () => void }) {
  const conn = tab.connId ? connOf(tab.connId) : null;
  const { state, pick, run, cancel, reset } = useScriptReplay(tab);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [importAction, setImportAction] = useState<{ kind: "review" | "template"; source: QueryReviewSource } | null>(null);

  const running = state.phase === "running";
  const close = () => {
    if (!running) onClose();
  };

  const file = state.phase === "idle" ? null : state.file;
  const singleQuery = file?.stmts.length === 1 && canReviewQuery(file.stmts[0].text) ? file.stmts[0].text : null;
  const hasParameters = !!file?.stmts.some(s => canParameterizeQuery(s.text) && queryParameters(s.text).length > 0);
  const prepare = (kind: "review" | "template") => {
    if (!conn || !singleQuery) return;
    const rt = rtOf(conn.id);
    const schema = rt.currentSchema ?? rt.info?.schema;
    setImportAction({ kind, source: { sql: singleQuery, connId: conn.id, source: dbSourceOf(conn), schema,
      fingerprint: rt.status === "connected" ? reviewFingerprint(connectionKey(conn), conn.env) : undefined } });
  };
  const writes = file ? file.stmts.filter((s) => isWrite(s.text)).length : 0;
  const prog = state.phase === "running" ? state.progress : null;
  const outcome = state.phase === "done" ? state.outcome : null;
  const pct = prog && prog.total > 0 ? Math.round((prog.done / prog.total) * 100) : 0;

  const exportFailures = () => {
    if (!file || !outcome || outcome.failures.length === 0) return;
    const base = file.name.replace(/\.sql$/i, "");
    downloadText(`${base}.failed.sql`, failuresToSql(outcome.failures, file.name), "text/plain", false);
    toast(`已导出 ${outcome.failures.length} 条失败语句`, "success");
  };

  return (
    <Modal keepMountedWhenInactive
      open
      onClose={close}
      closeOnOverlay={!running}
      className="modal-surface dbx-dlg wide dbx-sr"
      ariaLabel="回放 SQL 脚本"
    >
      <div className="hd">
        <Icon name="terminal" size={16} />
        回放 SQL 脚本
        <span className="dbx-muted" style={{ fontWeight: 400, fontSize: 12 }}>
          {conn?.name ?? "未选连接"} · {conn?.user ?? ""}
          {conn ? ` · ${ENV_LABEL[conn.env]}` : ""}
        </span>
      </div>

      <div className="bd one">
        <div className="dbx-sr-pick">
          <button type="button" className="dbx-btn" disabled={running} onClick={() => fileRef.current?.click()}>
            <Icon name="folder" size={16} />
            选择 .sql 文件
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".sql,text/plain"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void pick(f);
            }}
          />
          {file ? (
            <span className="dbx-sr-file" title={file.name}>
              <b>{file.name}</b>
              <span className="dbx-muted">
                {file.stmts.length} 条语句 · {file.encoding} · {fmtSize(file.bytes)}
              </span>
            </span>
          ) : (
            <span className="dbx-muted">UTF-8 读不出来会自动按 GBK 再读一次</span>
          )}
        </div>

        {state.phase === "idle" && state.error && (
          <div className="dbx-sr-alert" data-tone="bad">
            <Icon name="alertTriangle" size={16} />
            <span>{state.error}</span>
          </div>
        )}

        {file && (
          <div className="dbx-sr-preview">
            <div className="dbx-sr-caption">前几条语句</div>
            <ol>
              {file.stmts.slice(0, 3).map((s) => (
                <li key={`${s.startLine}-${s.start}`}>
                  <span className="dbx-muted">第 {s.startLine} 行</span>
                  <code className="dbx-mono">{firstLine(s.text) || "(空)"}</code>
                </li>
              ))}
            </ol>
            {file.stmts.length > 3 && (
              <div className="dbx-muted">… 共 {file.stmts.length} 条，按原文顺序执行</div>
            )}
          </div>
        )}

        {file && conn?.env === "prod" && writes > 0 && (
          <div className="dbx-sr-alert" data-tone="warn">
            <Icon name="alert" size={16} />
            <span>
              生产库：脚本里有 <b>{writes}</b> 条会改数据或结构的语句。开始回放时整批确认
              一次（列出前 5 条），确认后不再逐条打断。
            </span>
          </div>
        )}
        {hasParameters && <p className="dbx-sr-alert" data-tone="warn">
          {singleQuery ? "此查询需要填写参数。打开复查草稿后执行，或保存为查询模板。" : "脚本中包含需要填写参数的查询，请将其单独打开并逐条执行。"}
        </p>}

        {file && (
          <div className="dbx-sr-policy">
            <ScriptRunSettings tab={tab} running={running} />
          </div>
        )}

        {prog && (
          <div className="dbx-sr-prog" role="status">
            <div className="dbx-sr-progtext">
              <Icon name="spinner" size={16} />
              <span>
                {prog.done}/{prog.total} 条 · 正在执行第 {prog.line} 行
              </span>
              <span className="dbx-sp" />
              <button type="button" className="dbx-btn bad" onClick={cancel}>
                <Icon name="stop" size={16} />
                停止
              </button>
            </div>
            <code className="dbx-mono dbx-sr-current">{firstLine(prog.text) || "(空)"}</code>
            <div className="dbx-sr-bar" aria-hidden>
              <i style={{ transform: `scaleX(${pct / 100})` }} />
            </div>
          </div>
        )}

        {outcome && file && (
          <div className="dbx-sr-result">
            <div className="dbx-sr-sum">
              <Icon name={outcome.failures.length ? "alertTriangle" : "check"} size={16} />
              <span>
                执行了 <b>{outcome.done}</b>/{file.stmts.length} 条，成功{" "}
                <b>{outcome.done - outcome.failures.length}</b> 条
                {outcome.failures.length > 0 && (
                  <>
                    ，失败 <b>{outcome.failures.length}</b> 条
                  </>
                )}
              </span>
              <span className="dbx-sp" />
              {outcome.failures.length > 0 && (
                <button type="button" className="dbx-btn ghost" onClick={exportFailures}>
                  <Icon name="download" size={16} />
                  导出失败语句
                </button>
              )}
            </div>
            {outcome.stoppedByUser && (
              <div className="dbx-sr-alert" data-tone="warn">
                <Icon name="alert" size={16} />
                <span>生产库确认被取消，后面的语句没有执行。</span>
              </div>
            )}
            {outcome.rolledBack !== undefined && (
              <div className="dbx-sr-alert" data-tone="warn">
                <Icon name="alert" size={16} />
                <span>
                  已回滚到脚本开始：撤掉 <b>{outcome.rolledBack}</b> 条 DML。
                  脚本里执行过的 DDL 已被 Oracle 隐式提交，撤不回来。
                </span>
              </div>
            )}
            {outcome.failures.length > 0 && (
              <div className="dbx-sr-fails">
                <table className="dbx-sr-table">
                  <thead>
                    <tr>
                      <th>条</th>
                      <th>行</th>
                      <th>错误</th>
                      <th>语句</th>
                    </tr>
                  </thead>
                  <tbody>
                    {outcome.failures.map((f) => (
                      <tr key={`${f.index}-${f.line}`}>
                        <td>{f.index}</td>
                        <td>{f.line}</td>
                        <td className="dbx-sr-err">{f.error}</td>
                        <td>
                          <code className="dbx-mono dbx-sr-sql">{firstLine(f.text)}</code>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="dbx-muted dbx-sr-hint">
              改动按上面「脚本执行设置」里的提交方式处理：没提交的还在当前标签的事务里，去下面的「事务」条提交或回滚。
            </div>
          </div>
        )}
      </div>

      <div className="ft">
        <span className="dbx-muted">逐条执行 · 与「执行脚本」同一套策略与生产库确认</span>
        <span className="dbx-sp" />
        <button type="button" className="dbx-btn" disabled={running} onClick={close}>
          关闭
        </button>
        {file && !running && (
          <button type="button" className="dbx-btn" onClick={reset} title="清掉已选文件，重新选一个">
            重选
          </button>
        )}
        <button
          type="button"
          className="dbx-btn pri"
          disabled={running || !file || hasParameters}
          onClick={() => void run()}
        >
          <Icon name="play" size={16} />
          {state.phase === "done" ? "再跑一次" : running ? "执行中…" : "开始回放"}
        </button>
        {singleQuery && conn && !running && <>
          <button type="button" className="dbx-btn" onClick={() => prepare("template")}>导入为查询模板</button>
          <button type="button" className="dbx-btn" onClick={() => prepare("review")}>复查</button>
        </>}
      </div>
      {importAction?.kind === "review" && <QueryReviewDialog review={importAction.source} onClose={() => setImportAction(null)} />}
      {importAction?.kind === "template" && conn && <SaveQueryTemplate {...importAction.source} connId={conn.id}
        initialName={file?.name.replace(/\.sql$/i, "")} onClose={() => setImportAction(null)} />}
    </Modal>
  );
}
