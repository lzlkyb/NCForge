import { useRef, useState } from "react";
import type { Launch } from "../../hooks/useLaunch";
import { useReleaseDrop } from "../../hooks/useReleaseDrop";
import { formatSize, openFtpSettings } from "../../lib/ftp";
import { totalBytes } from "../../lib/launch";
import { releaseErrorText } from "../../lib/release";
import { useViewActive } from "../../lib/viewActivity";
import { Button } from "../ui/button";
import { Icon } from "../ui/icon";
import { Modal } from "../ui/Modal";
import { ReleaseStart } from "./ReleaseStart";
import { TestPicker } from "./TestPicker";
import { Receipts } from "./LaunchHistory";

export function LaunchTarget({ launch }: { launch: Launch }) {
  const { server, servers, date, setDate, setProject, progress } = launch;
  if (launch.loading) return <p>正在读取上线项目…</p>;
  if (launch.configError) return <p className="rw-error">{releaseErrorText(launch.configError)}</p>;
  if (!servers.length) return <div className="rw-line"><p>先配置接收补丁的服务器。</p>
    <Button variant="outline" onClick={openFtpSettings}>配置正式上线环境</Button></div>;
  return <div className="la-target">
    <label>上线项目<select value={server?.id ?? ""} disabled={!!progress} onChange={e => setProject(e.target.value)}>
      {!server && <option disabled value="">请重新选择项目</option>}
      {servers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
    </select></label>
    <label>提交日期<input type="date" value={date} disabled={!!progress} onChange={e => setDate(e.target.value)} /></label>
  </div>;
}

function Review({ launch, user, choose }: { launch: Launch; user: string; choose: () => void }) {
  const { server, files, progress, note, setMemo, sent, date } = launch;
  const author = launch.authorDraft ?? (user || server?.user || "");
  const duplicate = files.some(f => sent.has(f.sha));
  const submit = () => {
    localStorage.setItem("ncforge.launch.author", author.trim());
    void launch.submit(author);
  };
  return <>
    <div className="rw-line"><h3>补丁包（{files.length}）</h3>
      <button className="rw-link" disabled={!!progress} onClick={choose}><Icon name="history" />从测试记录选择</button>
      <button className="rw-link" disabled={!!progress} onClick={() => void launch.pick()}><Icon name="plus" />添加本地包</button>
    </div>
    <div className="rw-list">{files.map(file => <div key={file.sha} className="la-file">
      <span className="rw-box"><Icon name="package" size={20} /></span>
      <div><b className="rw-clip" title={file.path}>{file.name}</b>
        <small>{formatSize(file.size)} · {file.issue && "问题单 " + file.issue + " · "}{file.sources.join("、") || "本地添加"}</small>
        {sent.has(file.sha) && <p className="rw-error">该版本已提交此项目，请移除。</p>}</div>
      {launch.failed === file.sha && <button className="rw-link" disabled={!!progress} onClick={() => void launch.locate(file)}>重新定位</button>}
      <Button size="icon" variant="ghost" aria-label="移除补丁包" disabled={!!progress} onClick={() => launch.remove(file.sha)}><Icon name="close" /></Button>
    </div>)}</div>
    <div className="rw-line"><h3>上线说明</h3><label className="la-author">提交人
      <input value={author} maxLength={40} disabled={!!progress} onChange={e => launch.setAuthor(e.target.value)} /></label></div>
    <textarea aria-label="上线说明" placeholder="填写本次改动说明" value={note} disabled={!!progress} onChange={e => setMemo(e.target.value)} />
    {server && <details><summary><Icon name="folder" />提交至 {server.root}/{date}/</summary>
      <small>{server.host}:{server.port} · 按提交人和时间区分版本，保留原包及上线说明。</small></details>}
    {server?.protocol === "ftp" && <p className="warn">普通 FTP 使用明文传输，请确认网络可信。</p>}
    <footer className="la-foot"><div><b>{files.length} 个补丁包 · {formatSize(totalBytes(files))}</b>
      <small>请确认测试已通过，提交后由管理员汇总上线。</small></div>
      <Button onClick={submit} disabled={!server || !date || !author.trim() || !note.trim() || duplicate || !!progress || launch.reading || !!launch.historyError}>
        <Icon name="upload" />{progress || "确认提交"}</Button></footer>
  </>;
}

export function LaunchForm({ launch, user, more, directory }: { launch: Launch; user: string; more: () => void; directory: () => void }) {
  const [picker, setPicker] = useState(false);
  const host = useRef<HTMLElement>(null);
  const active = useViewActive();
  const { files, receipt, progress, pick } = launch;
  const hover = useReleaseDrop(host, active && !picker && !progress && !receipt.length, paths => void pick(paths));
  if (receipt.length) return <section className="rw-result la-success">
    <div className="rw-symbol"><Icon name="check" size={24} /></div><h2>已提交，等待管理员汇总上线</h2>
    <p>{receipt[0].env} · {receipt.length} 个补丁包</p>
    <div className="rw-list">{receipt.map(r => <div key={r.file.sha} className="la-file"><Icon name="package" />
      <div><b>{r.file.name}</b><small>{r.submission?.remote}</small>{r.detail && <p className="warn">{r.detail}</p>}</div></div>)}</div>
    <div className="rw-actions"><Button variant="outline" onClick={directory}>查看上线目录</Button><Button onClick={launch.reset}>继续提交</Button></div>
  </section>;
  return <main ref={host} className={"rw-main la-form" + (hover ? " drag" : "")}>
    <header><h2>提交正式上线补丁</h2><p>补丁上传后由管理员统一汇总上线。</p></header>
    <LaunchTarget launch={launch} />
    {launch.error && <p className="rw-error" role="alert">{launch.error}</p>}
    {launch.historyError && <p className="rw-error">{releaseErrorText(launch.historyError)}</p>}
    {files.length ? <Review launch={launch} key={launch.server?.id} user={user} choose={() => setPicker(true)} /> : <>
      <ReleaseStart hover={hover} picking={!!progress} pick={() => void pick()} chooseTests={() => setPicker(true)} />
      <Receipts launch={launch} more={more} />
    </>}
    {active && picker && <Modal open onClose={() => setPicker(false)} ariaLabel="从测试发版记录选择" className="modal-surface la-modal">
      <div className="rw-page"><div className="la-history"><div className="rw-line"><h2>从测试发版记录选择</h2>
        <Button variant="ghost" size="icon" aria-label="关闭" onClick={() => setPicker(false)}><Icon name="close" /></Button></div>
        <TestPicker launch={launch} modal bring={batch => { launch.add(batch); setPicker(false); }} />
      </div></div>
    </Modal>}
  </main>;
}
