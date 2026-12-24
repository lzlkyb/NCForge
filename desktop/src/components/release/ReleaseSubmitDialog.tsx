import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Modal } from "../ui/Modal";
import { DialogHeader, DialogTitle } from "../ui/dialog";
import { Button } from "../ui/button";
import { Icon } from "../ui/icon";
import { ReleaseRowsTable } from "./ReleaseRowsTable";
import { pickFile } from "../../lib/filePicker";
import { baseName, dirName, filePathKey } from "../../lib/workspace";
import { errorToast } from "../../lib/errorToast";
import { RELEASE_RECENT_KEY } from "../../hooks/useReleaseRecent";
import { newReleaseRow, releaseErrorText, releaseSubmit, resolveReleaseEnv, type ReleaseEnvs, type ReleaseRow } from "../../lib/release";

/** 提交发版。第一行是刚出的包；提交中全部输入禁用，失败原样显示服务端的话，成功换成结果页。 */
export function ReleaseSubmitDialog({ zipPath, envs, onClose, onShowRecent }: {
  zipPath: string;
  envs: ReleaseEnvs;
  onClose: () => void;
  onShowRecent: (envId: string) => void;
}) {
  const [envId, setEnvId] = useState(() => resolveReleaseEnv(envs));
  const [rows, setRows] = useState<ReleaseRow[]>(() => [newReleaseRow(zipPath)]);
  const [memo, setMemo] = useState("");
  const [restart, setRestart] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<string | null>(null);
  const queryClient = useQueryClient();

  const addZip = async () => {
    try {
      const path = await pickFile({ title: "选择要一起提交的补丁包", extensions: ["zip"], defaultPath: dirName(zipPath) });
      if (!path) return;
      if (!path.toLowerCase().endsWith(".zip")) return setError(`只能提交 zip 补丁包：${baseName(path)}`);
      setRows((prev) => prev.some((r) => filePathKey(r.path) === filePathKey(path)) ? prev : [...prev, newReleaseRow(path)]);
    } catch (e) {
      errorToast("打开文件选择框", e);
    }
  };
  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      const outcome = await releaseSubmit(envId, memo, restart, rows);
      setResult(outcome.msg || "提交成功");
      void queryClient.invalidateQueries({ queryKey: RELEASE_RECENT_KEY });
    } catch (e) {
      setError(`提交失败：${releaseErrorText(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return <Modal open onClose={busy ? () => {} : onClose} closeOnOverlay={false} ariaLabel="提交发版"
    className="w-[var(--w-modal-lg)] rounded-[var(--r-card)] modal-surface p-5">
    <DialogHeader><DialogTitle>提交发版</DialogTitle>
      <Button variant="ghost" size="icon" aria-label="关闭" disabled={busy} onClick={onClose}><Icon name="close" size={16} /></Button>
    </DialogHeader>
    {result !== null ? <>
      <div className="rl-result" data-tone="ok" role="status"><Icon name="check" size={16} /><span>{result}</span></div>
      <p className="rl-hint" style={{ marginTop: 10 }}>如果发出了重启命令，进度会显示在补丁页顶部，可以关闭本窗口。</p>
      <div className="rl-foot"><Button variant="outline" onClick={() => onShowRecent(envId)}>查看最近发版</Button><Button onClick={onClose}>关闭</Button></div>
    </> : <>
      <div className="rl-form">
        <label className="rl-field"><span>发版环境</span>
          <select className="rl-control" value={envId} disabled={busy} onChange={(e) => setEnvId(e.target.value)}>
            {envs.envs.map((env) => <option key={env.id} value={env.id}>{env.name}</option>)}
          </select></label>
        <ReleaseRowsTable rows={rows} busy={busy} onAdd={() => void addZip()}
          onChange={(i, patch) => setRows((prev) => prev.map((r, j) => (j === i ? { ...r, ...patch } : r)))}
          onRemove={(i) => setRows((prev) => prev.filter((_, j) => j !== i))} />
        <label className="rl-field"><span>发版说明</span>
          <textarea className="rl-control" value={memo} disabled={busy} placeholder="这次发版改了什么" onChange={(e) => setMemo(e.target.value)} /></label>
        <label className="rl-check"><input type="checkbox" checked={restart} disabled={busy} onChange={(e) => setRestart(e.target.checked)} />
          <span>打完补丁后发版上线并重启测试环境<small>是否允许重启由服务端决定，生产环境会拒绝；重启期间可以继续工作，完成后弹通知</small></span></label>
        {error && <div className="rl-result" data-tone="bad" role="alert"><Icon name="alertTriangle" size={16} /><span>{error}</span></div>}
      </div>
      <div className="rl-foot"><Button variant="outline" disabled={busy} onClick={onClose}>取消</Button>
        <Button isLoading={busy} loadingText="上传中" disabled={!envId} onClick={() => void submit()}>
          <Icon name="upload" size={16} />{error ? "重新提交" : "提交发版"}</Button></div>
    </>}
  </Modal>;
}
