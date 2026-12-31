import { useEffect, useRef, useState, type PointerEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Icon } from "../ui/icon";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { toast } from "../ui/toast";
import { FilePane, type PaneCommand } from "./FilePane";
import { NameDialog } from "./NameDialog";
import { ConflictDialog } from "./ConflictDialog";
import { LOCAL_KEY, localHome, remoteKey, useLocalList, useLocalPath, useRemoteList, useRemotePath } from "../../hooks/useFtp";
import { paneAt, usePaneDrag, type Side } from "../../hooks/usePaneDrag";
import { releaseErrorText } from "../../lib/release";
import { useViewActive } from "../../lib/viewActivity";
import {
  openFtpSettings, PROTOCOL_LABEL, datedDir, quickDir, remoteHome, renderSuffix, todayName, ftpLocalEnsureDir, ftpConflicts, ftpCount, ftpDelete, ftpEnqueue, ftpEnsureDir, ftpLocalHome, ftpLocalRename, ftpLocalTrash,
  ftpLocalMkdir, ftpLocalOpen, ftpMkdir, ftpPickFiles, ftpRename, childPath, groupByDir, picksOf, type Conflict, type FtpConflict, type Pick, type TransferRequest, type FtpServer,
} from "../../lib/ftp";

type Dialog =
  | { kind: "conflict"; req: TransferRequest; conflicts: Conflict[] }
  | { kind: "name"; side: Side; dir: string; from: string | null; enter: boolean }
  | { kind: "delete"; side: Side; dir: string; picks: Pick[]; files: number | null };

const other = (side: Side): Side => (side === "local" ? "remote" : "local");

/**
 * 一个 FTP 环境的双栏：左边本地、右边远程。上传 / 下载都是「一栏的选中项 → 另一栏的当前目录」，
 * 目录一律用列表返回的 `path`（不用输入框里的文字），不会拿 A 目录的名字去操作 B 目录。
 */
export function FtpPanes({ server, policy }: { server: FtpServer; policy: FtpConflict }) {
  const qc = useQueryClient();
  // 页面切走后只是隐藏：资源管理器拖进来的文件不能在别的页上触发上传
  const viewActive = useRef(true);
  viewActive.current = useViewActive();
  const [localPath, setLocalPath] = useLocalPath(server);
  const [remotePath, setRemotePath] = useRemotePath(server);
  const local = useLocalList(localPath);
  const remote = useRemoteList(server.id, remotePath);
  const [localSel, setLocalSel] = useState<string[]>([]);
  const [remoteSel, setRemoteSel] = useState<string[]>([]);
  const [drop, setDrop] = useState<{ side: Side | "dated"; hint: string } | null>(null);
  const [sideTab, setSideTab] = useState<Side>("local");
  // 多个目录的同名检查可能同时返回。保留每一组独立的覆盖选择，取消也只略过当前组。
  const [dialogs, setDialogs] = useState<(Dialog & { key: number })[]>([]);
  const sequence = useRef(0);
  const dialog = dialogs[0];
  const setDialog = (next: Dialog | null) => {
    const item = next && { ...next, key: ++sequence.current };
    setDialogs(queue => item ? [...queue, item] : queue.slice(1));
  };

  const pane = (side: Side) => side === "local"
    ? { q: local, sel: localSel, setSel: setLocalSel, go: (p: string) => { setLocalPath(p); setLocalSel([]); } }
    : { q: remote, sel: remoteSel, setSel: setRemoteSel, go: (p: string) => { setRemotePath(p); setRemoteSel([]); } };
  const fail = (e: unknown) => toast(releaseErrorText(e), "error");
  const refresh = (side: Side) => void qc.invalidateQueries({ queryKey: side === "local" ? LOCAL_KEY : remoteKey(server.id) });

  const send = async (base: Omit<TransferRequest, "suffix">) => {
    // 后缀只渲染这一次：同名弹窗里确认的名字和随后真正上传的必须一样
    const req = { ...base, suffix: base.direction === "up" ? renderSuffix(server.uploadSuffix) : "" };
    try {
      const conflicts = policy === "ask" ? await ftpConflicts(req) : [];
      if (conflicts.length) setDialog({ kind: "conflict", req, conflicts });
      else await ftpEnqueue(req, []);
    } catch (e) {
      fail(e);
    }
  };
  const transfer = (from: Side) => {
    const src = pane(from).q.data;
    const dst = pane(other(from)).q.data;
    if (!src || !dst) return toast("另一栏还没打开目录", "error");
    if ((from === "local" ? src : dst).path === "") return toast("请先在本地栏进入一个文件夹", "error");
    const picks = picksOf(src.entries, pane(from).sel);
    if (picks.length) void send({ serverId: server.id, direction: from === "local" ? "up" : "down", fromDir: src.path, picks, toDir: dst.path });
  };
  // 资源管理器拖进来或对话框选的本地路径（文件夹由后端按实际类型展开）
  const uploadPaths = (paths: string[], toDir: string) => {
    for (const g of groupByDir(paths)) {
      void send({ serverId: server.id, direction: "up", fromDir: g.dir, picks: g.names.map((name) => ({ name, isDir: false })), toDir });
    }
  };
  const uploadHere = (paths: string[]) => { if (remote.data) uploadPaths(paths, remote.data.path); };
  // 今天目录 / 一键上传的目录先逐级建好再进：一键上传查同名要目录在，右栏也能马上看着文件传完
  const enterDir = async (dir: string) => {
    try {
      await ftpEnsureDir(server.id, dir);
    } catch (e) {
      fail(e);
      return null;
    }
    pane("remote").go(dir);
    return dir;
  };
  const uploadDated = async (paths: string[]) => {
    if (!paths.length) return;
    if (server.quickTarget === "current") return uploadHere(paths);
    const dir = await enterDir(quickDir(server));
    if (dir) uploadPaths(paths, dir);
  };
  const hint = (side: Side, n: number) => side === "remote"
    ? `松开上传${n ? ` ${n} 项` : ""}到 ${remote.data?.path ?? ""}`
    : `松开下载${n ? ` ${n} 项` : ""}到 ${local.data?.path ?? ""}`;
  // 拖拽回调在按下时就绑定了，松开时要用最新的选中项和目录
  const latest = useRef({ transfer, uploadHere, uploadDated, hint, localSel, remoteSel });
  latest.current = { transfer, uploadHere, uploadDated, hint, localSel, remoteSel };
  const drag = usePaneDrag(
    (side) => setDrop(side ? { side, hint: latest.current.hint(side, (side === "remote" ? latest.current.localSel : latest.current.remoteSel).length) } : null),
    (from) => latest.current.transfer(from),
  );
  useEffect(() => {
    const off = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === "leave" || !viewActive.current) return setDrop(null);
      const at = paneAt(payload.position.x / devicePixelRatio, payload.position.y / devicePixelRatio);
      if (payload.type === "drop") {
        setDrop(null);
        if (at === "remote") latest.current.uploadHere(payload.paths);
        else if (at === "dated") void latest.current.uploadDated(payload.paths);
      } else if (at === "remote") setDrop({ side: "remote", hint: latest.current.hint("remote", 0) });
      else setDrop(at === "dated" ? { side: "dated", hint: "" } : null);
    });
    return () => void off.then((f) => f());
  }, []);

  // 弹窗关掉后焦点回到刚操作的那一栏：否则焦点落在 body 上，改完名紧接着按 Del / F2 没反应
  const acting = useRef<Side | null>(null);
  useEffect(() => {
    if (!dialog && acting.current) document.querySelector<HTMLElement>(`[data-pane="${acting.current}"]`)?.focus({ preventScroll: true });
  }, [dialog]);
  const askDelete = async (side: Side) => {
    const { q, sel } = pane(side);
    if (!q.data) return;
    const picks = picksOf(q.data.entries, sel);
    if (!picks.length) return;
    try {
      const files = side === "remote" && picks.some((p) => p.isDir) ? await ftpCount(server.id, q.data.path, picks) : null;
      setDialog({ kind: "delete", side, dir: q.data.path, picks, files });
    } catch (e) {
      fail(e);
    }
  };
  const command = (side: Side) => (cmd: PaneCommand) => {
    const { q, sel } = pane(side);
    acting.current = side;
    if (cmd === "refresh") refresh(side);
    else if (cmd === "transfer") transfer(side);
    else if (cmd === "delete") void askDelete(side);
    else if (!q.data) return;
    else if (cmd === "open") void ftpLocalOpen(q.data.path, sel.length === 1 ? sel[0] : null).catch(fail);
    else if (cmd !== "rename") setDialog({ kind: "name", side, dir: q.data.path, from: null, enter: cmd === "mkdirEnter" });
    else if (sel.length === 1) setDialog({ kind: "name", side, dir: q.data.path, from: sel[0], enter: false });
  };
  const remove = async (d: Extract<Dialog, { kind: "delete" }>) => {
    setDialog(null);
    try {
      if (d.side === "local") await ftpLocalTrash(d.dir, d.picks.map((p) => p.name));
      else await ftpDelete(server.id, d.dir, d.picks);
      pane(d.side).setSel([]);
    } catch (e) {
      fail(e);
    }
    refresh(d.side);
  };
  const rename = async (d: Extract<Dialog, { kind: "name" }>, name: string) => {
    if (d.from === null) await (d.side === "local" ? ftpLocalMkdir(d.dir, name) : ftpMkdir(server.id, d.dir, name));
    else if (d.side === "local") await ftpLocalRename(d.dir, d.from, name);
    else await ftpRename(server.id, d.dir, d.from, name);
    setDialog(null);
    if (d.enter) return pane(d.side).go(childPath(d.side, d.dir, name));
    refresh(d.side);
    pane(d.side).setSel([name]);
  };

  const paneProps = (side: Side) => {
    const p = pane(side);
    return {
      side, listing: p.q.data, error: p.q.error, loading: p.q.isFetching, selected: p.sel, onSelect: p.setSel, onOpen: p.go,
      dropHint: drop?.side === side ? drop.hint : null, onCommand: command(side), wasDrag: drag.wasDrag,
      onDragStart: (e: PointerEvent, n: number) => drag.begin(e, side, n),
    };
  };
  return <>
    <button type="button" data-pane="dated" onClick={() => void ftpPickFiles().then(uploadDated, fail)}
      className="ftp-dated" data-over={drop?.side === "dated" || undefined}>
      <Icon name="upload" size={16} />把文件拖到这里，或点击选择，{server.quickTarget === "current"
        ? <>上传到远程当前目录<span className="font-mono">{remotePath}</span></>
        : <>上传到 {server.name} 的{server.quickTarget === "today" && server.todayDir ? "今天目录" : "默认目录"}<span className="font-mono">{quickDir(server)}</span></>}
    </button>
    <div className="la-seg ftp-side-tabs">
      <button aria-pressed={sideTab === "local"} onClick={() => setSideTab("local")}>本地</button>
      <button aria-pressed={sideTab === "remote"} onClick={() => setSideTab("remote")}>远程</button>
    </div>
    <div className="ftp-panes" data-side={sideTab}>
      <FilePane {...paneProps("local")} title="本地" path={localPath ?? ""}
        quick={<>
          <Button variant="ghost" size="icon" aria-label="默认目录" title={`默认目录：${server.localDir || "用户目录"}`}
            onClick={() => void localHome(server).then(pane("local").go)}><Icon name="home" size={16} /></Button>
          {server.todayDir && <Button variant="ghost" size="icon" aria-label="今天" title="快速进入今天目录"
            onClick={() => void localHome(server).then((home) => ftpLocalEnsureDir(home, [todayName()])).then(pane("local").go, fail)}><Icon name="calendar" size={16} /></Button>}
        </>}
        errorAction={<Button size="sm" variant="outline" className="self-start" onClick={() => void ftpLocalHome().then(pane("local").go)}>回到用户目录</Button>} />
      <FilePane {...paneProps("remote")} path={remotePath}
        quick={<>
          <Button variant="ghost" size="icon" aria-label="默认目录" title={`默认目录：${remoteHome(server)}`}
            onClick={() => pane("remote").go(remoteHome(server))}><Icon name="home" size={16} /></Button>
          {server.todayDir && <Button variant="ghost" size="icon" aria-label="今天" title="快速进入今天目录"
            onClick={() => void enterDir(datedDir(server))}><Icon name="calendar" size={16} /></Button>}
        </>}
        title={<><span className="truncate">{server.name}</span><Badge variant={server.protocol === "ftp" ? "destructive" : "secondary"}>{PROTOCOL_LABEL[server.protocol]}</Badge>
          <span className="truncate">{server.host}:{server.port} · {server.user}</span></>}
        errorAction={<div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => void remote.refetch()}>重连</Button>
          <Button size="sm" variant="ghost" onClick={openFtpSettings}>去设置</Button></div>} />
    </div>
    {dialog?.kind === "conflict" && <ConflictDialog key={dialog.key} conflicts={dialog.conflicts}
      target={dialog.req.direction === "up" ? `从 ${dialog.req.fromDir} 上传到 ${server.name} ${dialog.req.toDir}` : `下载到 ${dialog.req.toDir}`}
      onCancel={() => setDialog(null)}
      onConfirm={(overwrite) => { setDialog(null); void ftpEnqueue(dialog.req, overwrite).catch(fail); }} />}
    {dialog?.kind === "name" && <NameDialog title={dialog.from !== null ? "重命名" : dialog.enter ? "创建目录并进入" : "创建目录"}
      label={dialog.from === null ? `在 ${dialog.dir} 下创建` : "新名字"} initial={dialog.from ?? ""}
      onCancel={() => setDialog(null)} onSubmit={(name) => rename(dialog, name)} />}
    <ConfirmDialog open={dialog?.kind === "delete"} variant={dialog?.kind === "delete" && dialog.side === "remote" ? "destructive" : undefined}
      title={dialog?.kind === "delete" ? (dialog.side === "local" ? `把 ${dialog.picks.length} 项移到回收站？` : `删除 ${server.name} 上的 ${dialog.picks.length} 项？`) : ""}
      confirmLabel="删除" onCancel={() => setDialog(null)} onConfirm={() => dialog?.kind === "delete" && void remove(dialog)}
      description={dialog?.kind === "delete" && <span className="flex flex-col gap-2">
        <span>{dialog.dir} 下的：</span>
        <span className="max-h-40 overflow-y-auto font-mono text-xs">{dialog.picks.map((p) => <span key={p.name} className="block">{p.name}{p.isDir ? "/（文件夹，连同里面的内容）" : ""}</span>)}</span>
        {dialog.files !== null && <span>共 {dialog.files} 个文件。</span>}
        <span className={dialog.side === "remote" ? "text-destructive-ink" : ""}>{dialog.side === "remote" ? "服务器上删除后不能恢复。" : "可以到回收站里还原。"}</span>
      </span>} />
  </>;
}
