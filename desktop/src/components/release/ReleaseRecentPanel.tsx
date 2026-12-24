import { useState } from "react";
import { Icon } from "../ui/icon";
import { ReleaseRestartDialog } from "./ReleaseRestartDialog";
import { useReleaseRecent } from "../../hooks/useReleaseRecent";
import { releaseErrorText, statusTone, type Bill, type ReleaseEnvs } from "../../lib/release";

function BillRows({ bill }: { bill: Bill }) {
  if (bill.rows.length === 0) return <p className="rl-hint">这张单子没有补丁行</p>;
  return <table className="rl-table">
    <colgroup><col style={{ width: 44 }} /><col /><col style={{ width: 84 }} /><col style={{ width: 80 }} /><col style={{ width: 64 }} /><col style={{ width: 76 }} /><col style={{ width: "28%" }} /></colgroup>
    <thead><tr><th>行号</th><th>补丁包</th><th>范围</th><th>问题单号</th><th>测试人</th><th>执行状态</th><th>失败原因</th></tr></thead>
    <tbody>{bill.rows.map((row, i) => <tr key={`${i}-${row.crowno}`}>
      <td>{row.crowno}</td><td className="rl-file">{row.files}</td><td>{row.scope}</td><td>{row.questionid}</td><td>{row.tester}</td>
      <td><span className="rl-tag" data-tone={statusTone(row.state)}>{row.state}</span></td>
      <td className={row.failreason ? "rl-error" : undefined}>{row.failreason || "—"}</td>
    </tr>)}</tbody>
  </table>;
}

/** 补丁页「最近发版」页签：只读，点单号展开行；右上角可重启测试环境。 */
export function ReleaseRecentPanel({ envs, envId, onEnvChange, onPickZip }: {
  envs: ReleaseEnvs;
  envId: string;
  onEnvChange: (id: string) => void;
  onPickZip: () => void;
}) {
  const recent = useReleaseRecent(envId);
  const [open, setOpen] = useState<string | null>(null);
  const [restarting, setRestarting] = useState(false);
  const bills = recent.data ?? [];
  const updated = recent.dataUpdatedAt ? new Date(recent.dataUpdatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
  return <>
    <div className="rl-panel-head">
      <span>环境</span>
      <select className="rl-control" aria-label="发版环境" value={envId} onChange={(e) => onEnvChange(e.target.value)}>
        {envs.envs.map((env) => <option key={env.id} value={env.id}>{env.name}</option>)}
      </select>
      <span className="rl-hint">我提交的最近 10 张{updated && ` · ${updated} 更新`}</span>
      <span className="pk-sp" />
      <button type="button" className="pk-btn" onClick={onPickZip}><Icon name="upload" size={16} />选择补丁包提交…</button>
      <button type="button" className="pk-btn" disabled={!envId} onClick={() => setRestarting(true)}><Icon name="power" size={16} />重启测试环境…</button>
      <button type="button" className="pk-btn" disabled={recent.isFetching || !envId} onClick={() => void recent.refetch()}>
        <Icon name="refresh" size={16} className={recent.isFetching ? "animate-spin" : undefined} />刷新</button>
    </div>
    <div className="rl-panel">
      {recent.error ? <div className="rl-result" data-tone="bad" role="alert" style={{ margin: 12 }}>
        <Icon name="alertTriangle" size={16} /><span>查询失败：{releaseErrorText(recent.error)}</span></div>
        : recent.isPending ? <div className="rl-empty">正在查询…</div>
        : bills.length === 0 ? <div className="rl-empty">还没有发版单。出包后点横幅里的「提交发版…」，或点右上角「选择补丁包提交…」开始。</div>
        : bills.map((bill) => <div key={bill.vbillcode} className="rl-bill">
          <button type="button" className="rl-bill-head" aria-expanded={open === bill.vbillcode}
            onClick={() => setOpen(open === bill.vbillcode ? null : bill.vbillcode)}>
            <Icon name={open === bill.vbillcode ? "chevronDown" : "chevronRight"} size={16} />
            <code>{bill.vbillcode}</code><span className="rl-tag" data-tone={statusTone(bill.status)}>{bill.status}</span>
            <span className="rl-bill-memo" title={bill.memo}>{bill.memo}</span><span className="rl-hint">{bill.time}</span>
          </button>
          {open === bill.vbillcode && <div className="rl-bill-body"><BillRows bill={bill} /></div>}
        </div>)}
    </div>
    {restarting && <ReleaseRestartDialog envId={envId} onClose={() => setRestarting(false)} />}
  </>;
}
