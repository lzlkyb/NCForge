import { useState } from "react";
import { Button } from "../ui/button";
import { Icon } from "../ui/icon";
import { FtpPanes } from "./FtpPanes";
import { TransferList } from "./TransferList";
import { useFtpEvents, useRemoteList } from "../../hooks/useFtp";
import { releaseErrorText } from "../../lib/release";
import { authorOf, totalBytes } from "../../lib/launch";
import { pickFolder } from "../../lib/folderPicker";
import { formatSize, formatTime, ftpEnqueue, ftpConflicts, type FtpServer, type FtpConflict, type Conflict, type TransferRequest } from "../../lib/ftp";
import { ConflictDialog } from "./ConflictDialog";
import "../../ftp.css";

function Directory({ server, path, policy }: { server: FtpServer; path: string; policy: FtpConflict }) {
  const listing = useRemoteList(server.id, path);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState<{ req: TransferRequest; conflicts: Conflict[] } | null>(null);
  const entries = listing.data?.entries ?? [];
  const rows = entries.filter(e => !e.isDir && /\.zip$/i.test(e.name) && e.name.toLowerCase().includes(query.trim().toLowerCase()));
  const chosen = rows.filter(e => selected.includes(e.name));
  const all = !!rows.length && rows.length === chosen.length;
  const enqueue = async (req: TransferRequest, overwrite: string[]) => {
    setBusy(true);
    try { await ftpEnqueue(req, overwrite); setSelected([]); }
    catch (e) { setError(releaseErrorText(e)); }
    finally { setBusy(false); setDialog(null); }
  };
  const download = async () => {
    if (!listing.data || !chosen.length || busy) return;
    setError("");
    setBusy(true);
    try {
      const toDir = await pickFolder({ title: "保存上线补丁", defaultPath: server.localDir || undefined });
      if (!toDir) return;
      const names = new Set(entries.filter(e => !e.isDir).map(e => e.name));
      const picks = chosen.flatMap(({ name }) => names.has(name + ".json") ? [name, name + ".json"] : [name]).map(name => ({ name, isDir: false }));
      const req: TransferRequest = { serverId: server.id, direction: "down", fromDir: listing.data.path, toDir, picks, suffix: "" };
      const conflicts = policy === "ask" ? await ftpConflicts(req) : [];
      if (conflicts.length) setDialog({ req, conflicts });
      else await enqueue(req, []);
    } catch (e) { setError(releaseErrorText(e)); }
    finally { setBusy(false); }
  };
  return <>
    <div className="la-tools"><h3>{rows.length} 个补丁包</h3>
      <input type="search" aria-label="搜索上线补丁" placeholder="搜索补丁或提交人" value={query} onChange={e => { setQuery(e.target.value); setSelected([]); }} />
      <Button variant="ghost" size="icon" aria-label="刷新目录" disabled={listing.isFetching} onClick={() => void listing.refetch()}><Icon name="refresh" /></Button>
    </div>
    {listing.error ? <p role="alert" className="rw-error">{releaseErrorText(listing.error)}</p> : <div className="rw-list">
      <div className="la-dir la-heading"><input type="checkbox" aria-label="全选上线补丁" checked={all} disabled={!rows.length}
        onChange={() => setSelected(all ? [] : rows.map(e => e.name))} /><span>补丁名称</span><span>提交人</span><span>大小</span><span>时间</span></div>
      {rows.map(e => <label className="la-dir" key={e.name} data-selected={selected.includes(e.name)}>
        <input type="checkbox" checked={selected.includes(e.name)} onChange={() => setSelected(prev => prev.includes(e.name) ? prev.filter(n => n !== e.name) : [...prev, e.name])} />
        <span className="rw-clip" title={e.name}>{e.name}</span><span className="rw-clip">{authorOf(e.name)}</span>
        <span>{formatSize(e.size)}</span><time>{formatTime(e.modified).slice(11)}</time></label>)}
      {!rows.length && <p className="rw-none">{listing.isFetching ? "正在读取目录…" : "暂无匹配的补丁包"}</p>}
    </div>}
    {error && <p role="alert" className="rw-error">{error}</p>}
    <footer className="la-foot"><div><b>已选 {chosen.length} 个 · {formatSize(totalBytes(chosen))}</b><small>包含对应的上线说明文件</small></div>
      <Button disabled={!!listing.error || busy || !chosen.length} onClick={() => void download()}><Icon name="download" />批量下载</Button></footer>
    {dialog && <ConflictDialog target={dialog.req.toDir} conflicts={dialog.conflicts} onCancel={() => setDialog(null)}
      onConfirm={overwrite => { if (!busy) void enqueue(dialog.req, overwrite); }} />}
  </>;
}

export function FtpTab({ server, path, files, policy }: { server: FtpServer; path: string; files: boolean; policy: FtpConflict }) {
  useFtpEvents();
  // 编辑保留 id。地址或默认路径改变时，旧面板的目录、选择和未决对话框必须一起销毁。
  const identity = JSON.stringify(server);
  return <>
    {files ? <FtpPanes key={identity} server={server} policy={policy} /> :
      path && <Directory key={identity + path} server={server} path={path} policy={policy} />}
    <TransferList />
  </>;
}
