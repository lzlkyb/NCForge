import "../../db-console.css";
import { Modal } from "../ui/Modal";
import { Icon } from "../ui/icon";
import { useConnRt } from "../../lib/dbStore";
import { useStructDiff } from "../../hooks/useStructDiff";
import { ConnPicker } from "./ConnPicker";
import { StructDiffResult } from "./StructDiffResult";

/**
 * 表结构对比（DDL diff）。
 *
 * 左侧固定是「这张表」（用户是从表页打开的，基准就是他正在看的那个环境的表），
 * 右侧自由选连接 + schema + 表名——跨环境核对结构就是这个动作。
 *
 * 生成脚本但**不执行**：脚本在结果区列出来由人自己挑着跑。真正的风险不在比，
 * 而在「一键把生产表改成开发表」，那一步不该由界面代劳。
 */
export function StructDiffDialog({ connId, table, tabId, onClose }: {
  connId: string;
  table: string;
  tabId?: string;
  onClose: () => void;
}) {
  const left = useConnRt(connId);
  const leftOwner = (left.currentSchema ?? left.info?.schema ?? "").toUpperCase();
  const { rightConn, owner, other, busy, err, res, patch, pick, run } = useStructDiff({ connId, table, tabId, leftOwner });
  const canRun = !!leftOwner && !!owner.trim() && !!other.trim() && !busy;

  return (
    <Modal open onClose={onClose} className="modal-surface dbx-dlg wide" ariaLabel={`对比 ${table} 的表结构`}>
      <div className="hd">
        <Icon name="columns" size={16} />
        表结构对比
        <span className="dbx-muted" style={{ fontWeight: 400, fontSize: 12 }}>左侧是当前表，右侧改成左侧的样子</span>
      </div>
      <div className="bd one">
        <div className="dbx-diff-sides">
          <div className="dbx-diff-side">
            <span className="dbx-diff-side-label">左（基准）</span>
            <span className="dbx-mono">{leftOwner ? `${leftOwner}.${table.toUpperCase()}` : "…"}</span>
          </div>
          <div className="dbx-diff-side">
            <span className="dbx-diff-side-label">右（要改成左边）</span>
            <ConnPicker connId={rightConn} onPick={pick} disabled={busy} compact />
            <input
              className="dbx-inp mono"
              style={{ width: 120 }}
              value={owner}
              placeholder="schema"
              aria-label="右侧 schema"
              disabled={busy}
              onChange={(e) => patch({ owner: e.target.value.toUpperCase() })}
            />
            <input
              className="dbx-inp mono"
              style={{ width: 200 }}
              value={other}
              placeholder="表名"
              aria-label="右侧表名"
              disabled={busy}
              onChange={(e) => patch({ other: e.target.value.toUpperCase() })}
              onKeyDown={(e) => !e.nativeEvent.isComposing && e.key === "Enter" && void run()}
            />
          </div>
        </div>
        {!leftOwner && <div className="dbx-hint">左侧连接还没读到当前 schema，先连上（或先切一次 schema）再来对比。</div>}
        {err && <div role="alert" className="dbx-err" style={{ marginTop: 8 }}>{err}</div>}
        {busy && <div className="dbx-hint" role="status" style={{ marginTop: 8 }}>正在读两侧数据字典… 可离开此窗口，从本表「更多表操作 → 与另一张表对比结构」重开查看结果。</div>}
        {res && <StructDiffResult diff={res} />}
      </div>
      <div className="ft">
        <span className="dbx-muted">
          {res ? (res.ddl.length === 0 ? "结构一致" : `${res.ddl.length} 条待执行语句 · 不会自动执行`) : "读的是数据字典，不改任何东西"}
        </span>
        <span className="dbx-sp" />
        <button type="button" className="dbx-btn ghost" onClick={onClose}>{busy ? "转到后台" : "关闭"}</button>
        <button type="button" className="dbx-btn" disabled={!canRun} onClick={() => void run()}>
          <Icon name={busy ? "spinner" : "columns"} size={16} />
          {busy ? "对比中…" : res ? "重新对比" : "开始对比"}
        </button>
      </div>
    </Modal>
  );
}
