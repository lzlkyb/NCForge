import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Icon } from "../ui/icon";
import { SettingsRow } from "../ui/SettingsRow";
import { SettingsChoice } from "../ui/SettingsChoice";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { toast } from "../ui/toast";
import { FtpServerDialog } from "./FtpServerDialog";
import { SERVERS_KEY, forgetDirs, useFtpServers } from "../../hooks/useFtp";
import { releaseErrorText } from "../../lib/release";
import { PROTOCOL_LABEL, ftpPolicySet, ftpServerDelete, hasPassword, type FtpConflict, type FtpServer } from "../../lib/ftp";

function status(s: FtpServer): string {
  if (!hasPassword(s)) return "还没有保存密码";
  if (s.protocol === "ftp") return "明文传输，账号密码可能被截获";
  return s.fingerprint ? "服务器指纹已确认" : "服务器指纹还没确认，到编辑里点「测试连接」";
}

/** 设置页「正式上线环境」：FTP / FTPS / SFTP 服务器列表 + 添加 / 编辑 / 删除，以及同名文件怎么处理。 */
export function FtpServerSettings() {
  const qc = useQueryClient();
  const { data, error } = useFtpServers();
  const [editing, setEditing] = useState<FtpServer | "new" | null>(null);
  const [removing, setRemoving] = useState<FtpServer | null>(null);
  const remove = async (s: FtpServer) => {
    try { qc.setQueryData(SERVERS_KEY, await ftpServerDelete(s.id)); forgetDirs(qc, s.id); } catch (e) { toast(`删除失败：${releaseErrorText(e)}`, "error"); }
    setRemoving(null);
  };
  const setPolicy = async (policy: FtpConflict) => {
    try { qc.setQueryData(SERVERS_KEY, await ftpPolicySet(policy)); } catch (e) { toast(`保存失败：${releaseErrorText(e)}`, "error"); }
  };
  const servers = data?.servers ?? [];
  return <div className="settings-group">
    {error && <SettingsRow label="读取 FTP 配置失败" sub={releaseErrorText(error)} />}
    {servers.map((s) => <SettingsRow key={s.id}
      label={<span className="inline-flex items-center gap-2">{s.name}
        <Badge variant={s.protocol === "ftp" ? "destructive" : "secondary"}>{PROTOCOL_LABEL[s.protocol]}</Badge></span>}
      sub={`${s.host}:${s.port} · ${s.user} · ${s.root || "/"} · ${status(s)}`}
      control={<div className="flex gap-1">
        <Button size="sm" variant="outline" onClick={() => setEditing(s)}>编辑</Button>
        <Button size="sm" variant="ghost" aria-label={`删除 ${s.name}`} onClick={() => setRemoving(s)}><Icon name="trash" size={16} /></Button>
      </div>} />)}
    {data && <SettingsRow label="文件管理同名处理" sub="适用于文件管理和批量下载。上线提交始终保留原版本" control={<SettingsChoice label="同名文件" value={data.conflict}
      options={[{ value: "ask", label: "询问" }, { value: "overwrite", label: "覆盖" }, { value: "skip", label: "跳过" }]}
      onChange={(v) => void setPolicy(v as FtpConflict)} />} />}
    <SettingsRow label={servers.length ? "" : "还没有上线项目"} last
      sub={servers.length ? undefined : "配置后可在「补丁发版 → 上线提交」上传补丁"}
      control={<Button size="sm" onClick={() => setEditing("new")}><Icon name="plus" size={16} />添加上线项目</Button>} />
    {editing && <FtpServerDialog server={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    <ConfirmDialog open={!!removing} title={`删除上线项目「${removing?.name ?? ""}」？`} variant="destructive" confirmLabel="删除"
      description="同时删掉本机保存的密码。服务器上的文件不受影响。"
      onCancel={() => setRemoving(null)} onConfirm={() => removing && void remove(removing)} />
  </div>;
}
