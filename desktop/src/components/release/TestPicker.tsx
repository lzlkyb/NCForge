import { useState } from "react";
import type { Launch } from "../../hooks/useLaunch";
import { formatSize, formatTime } from "../../lib/ftp";
import { pickFile } from "../../lib/filePicker";
import { totalBytes, verifyFile, type LaunchFile, type LaunchRecord } from "../../lib/launch";
import { releaseErrorText } from "../../lib/release";
import { Button } from "../ui/button";
import { Icon } from "../ui/icon";

interface Props { launch: Launch; bring: (files: LaunchFile[]) => void; modal?: boolean }
export function TestPicker({ launch, bring, modal }: Props) {
  const [query, setQuery] = useState("");
  const [env, setEnv] = useState("");
  const [selected, setSelected] = useState(new Map<string, LaunchFile>());
  const [errors, setErrors] = useState(new Map<string, string>());
  const [checking, setChecking] = useState(false);
  const [open, setOpen] = useState<LaunchRecord | null>(null);
  const tests = launch.records.filter(r => !r.submission);
  const added = new Set(launch.files.map(f => f.sha));
  const ready = (r: LaunchRecord) => r.ok && !added.has(r.file.sha) && !launch.sent.has(r.file.sha);
  const rows = tests.filter(({ env: name, file }) => (!env || env === name) &&
    [file.name, file.note, file.issue].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const eligible = rows.filter(ready);
  const all = eligible.length > 0 && eligible.every(r => selected.has(r.file.sha));
  const chosen = [...selected.values()].filter(f => !added.has(f.sha) && !launch.sent.has(f.sha));
  const count = tests.filter(r => ready(r) && selected.has(r.file.sha)).length - chosen.length;
  const toggle = async (batch: LaunchRecord[], on: boolean, locate = false) => {
    const next = new Map(selected);
    const inspected = new Set<string>();
    const issues = new Map(errors);
    setChecking(true);
    try {
      for (const { file } of batch) {
        const { sha } = file;
        if (!on) { next.delete(sha); continue; }
        const version = JSON.stringify([file.path, sha]);
        if (next.has(sha) || inspected.has(version)) continue;
        inspected.add(version);
        try {
          const path = locate ? await pickFile({ title: "重新定位原补丁包", extensions: ["zip"] }) : file.path;
          if (!path) continue;
          const verified = await verifyFile(file, path);
          const sources = [...new Set(tests.filter(r => r.ok && r.file.sha === sha).map(r => r.env))];
          next.set(sha, { ...verified, sources });
          issues.delete(sha);
        } catch (e) { issues.set(sha, e instanceof Error ? e.message : releaseErrorText(e)); }
      }
      setSelected(next);
      setErrors(issues);
    } finally { setChecking(false); }
  };
  return <>
    <div className="la-tools">
      <input type="search" aria-label="搜索测试补丁" placeholder="搜索问题单号、补丁名称或说明" value={query} onChange={e => setQuery(e.target.value)} />
      <select aria-label="筛选测试环境" value={env} onChange={e => setEnv(e.target.value)}>
        <option value="">所有环境</option>
        {[...new Set(tests.map(r => r.env))].map(name => <option key={name}>{name}</option>)}
      </select>
    </div>
    {launch.historyError && <p role="alert" className="rw-error">{releaseErrorText(launch.historyError)}</p>}
    <div className="rw-list">
      <div className="la-row la-heading">
        <input type="checkbox" aria-label="全选可提交补丁" disabled={!eligible.length || checking} checked={all} onChange={() => void toggle(eligible, !all)} />
        <span>补丁包</span><span>测试环境</span><span>发版时间</span><span>状态</span>
      </div>
      {rows.map((row, i) => {
        const { file, ok, at } = row;
        const available = ready(row);
        const issue = available && errors.get(file.sha);
        const checked = available && selected.has(file.sha);
        return <div key={i}>
          <div className="la-row" data-selected={checked}>
            <input type="checkbox" aria-label={"选择 " + file.name + " " + row.env} disabled={checking || !available} checked={checked}
              onChange={() => void toggle([row], !checked)} />
            <button className="la-doc" aria-expanded={open === row} onClick={() => setOpen(open === row ? null : row)}>
              <Icon name="package" /><span><b className="rw-clip" title={file.name}>{file.name}</b>
                <small>{file.issue && "问题单 " + file.issue + " · "}{formatSize(file.size)}</small></span>
            </button>
            <span className="rw-clip" title={row.env}>{row.env}</span><time title={formatTime(at / 1000)}>{formatTime(at / 1000).slice(5)}</time>
            {issue ? <button className="rw-link" disabled={checking} onClick={() => void toggle([row], true, true)}>重新定位</button> :
              <span className="rw-status" data-tone={!ok ? "bad" : available ? "ok" : undefined}><i />
                {!ok ? "未成功" : launch.sent.has(file.sha) ? "已提交" : added.has(file.sha) ? "已添加" : "可提交"}</span>}
            <button aria-label="查看详情" onClick={() => setOpen(open === row ? null : row)}><Icon name={open === row ? "chevronDown" : "chevronRight"} /></button>
          </div>
          {issue && <p className="rw-error" role="alert">{issue}</p>}
          {open === row && <div className="rw-details">{file.note}<p>{row.detail}</p><small>{file.path}</small></div>}
        </div>;
      })}
      {!rows.length && <p className="rw-none">{launch.reading ? "正在加载…" : tests.length ? "没有匹配的测试记录" : "暂无本机测试补丁。旧发版单没有文件校验值，可从本地选包。"}</p>}
    </div>
    <footer className="la-foot">
      <div><b>{checking ? "正在核对原包…" : chosen.length ? "已选 " + chosen.length + " 个补丁包 · " + formatSize(totalBytes(chosen)) : "勾选测试补丁后可提交上线"}</b>
        <small>{count > 0 ? "已合并 " + count + " 条跨环境重复记录" : "同一版本只提交一次"}</small></div>
      {!!chosen.length && <button className="rw-link" disabled={checking} onClick={() => setSelected(new Map())}>清空</button>}
      <Button disabled={checking || !chosen.length} onClick={() => bring(chosen)}><Icon name="upload" />{modal ? "添加到上线提交" : "上线提交"}</Button>
    </footer>
  </>;
}
