import { useState } from "react";
import { formatTime } from "../../lib/ftp";
import type { Launch } from "../../hooks/useLaunch";
import type { LaunchFile } from "../../lib/launch";
import { releaseErrorText, type ReleaseEnv } from "../../lib/release";
import { ReleaseHistory, type RecordFilter } from "./ReleaseHistory";
import { TestPicker } from "./TestPicker";

export function Receipts({ launch, more }: { launch: Launch; more?: () => void }) {
  const rows = launch.records.filter(r => r.submission);
  return <section className="rw-recent">
    <div className="rw-line"><h3>{more ? "最近提交" : "上线提交"}</h3>{more && <button className="rw-link" onClick={more}>查看全部</button>}</div>
    {launch.historyError && <p className="rw-error">{releaseErrorText(launch.historyError)}</p>}
    <div className="rw-list">
      {(more ? rows.slice(0, 3) : rows).map(({ file, at, env, submission }, i) => <details key={i} className="la-receipt">
        <summary><span className="rw-clip">{file.name}</span><span className="rw-clip">{env}</span><span className="rw-status" data-tone="ok">已提交</span><time>{formatTime(at / 1000).slice(5)}</time></summary>
        <p>{file.note}</p><small>{submission?.author} · {submission?.remote}</small>
      </details>)}
      {!rows.length && <p className="rw-none">{launch.reading ? "正在加载…" : "暂无上线提交记录"}</p>}
    </div>
  </section>;
}
export function LaunchHistory({ launch, envs, initial, bring }: {
  launch: Launch; envs: ReleaseEnv[]; initial: RecordFilter; bring: (files: LaunchFile[]) => void;
}) {
  const [tab, setTab] = useState(initial.submitted ? "上线提交" : "全部");
  return <main className="la-history">
    <div className="rw-line"><h2>发版记录</h2><div className="la-seg">
      {["全部", "测试发版", "上线提交"].map(t => <button key={t} aria-pressed={t === tab} onClick={() => setTab(t)}>{t}</button>)}
    </div></div>
    {tab === "测试发版" ? <>
      {launch.servers.length > 1 && <label className="rw-line">上线项目
        <select value={launch.server?.id ?? ""} onChange={e => launch.setProject(e.target.value)}>
          {!launch.server && <option value="" disabled>请重新选择项目</option>}
          {launch.servers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </label>}
      <TestPicker key={launch.server?.id} launch={launch} bring={bring} />
    </> : <>
      {tab === "全部" && <><h3>测试发版单</h3><ReleaseHistory envs={envs} initial={initial} /></>}
      <Receipts launch={launch} />
    </>}
  </main>;
}
