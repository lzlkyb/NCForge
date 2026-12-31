import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Icon } from "../ui/icon";
import { SettingsRow } from "../ui/SettingsRow";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { RELEASE_ENVS_KEY, useReleaseEnvs } from "../../hooks/useReleaseEnvs";
import "../../release.css";
import { releaseEnvDelete, releaseEnvSave, releaseEnvTest, releaseErrorText, type ReleaseEnv, type ReleaseEnvInput, type ReleaseEnvs } from "../../lib/release";

const EMPTY: ReleaseEnvInput = { id: null, name: "", url: "", user: "", secret: "" };
type Note = { tone: "ok" | "bad"; text: string; envId: string | null };

/** 设置 · 发版环境。密钥只显示「已保存 / 未设置」，编辑时留空即保留原密钥。 */
export function ReleaseEnvSettings() {
  const { data } = useReleaseEnvs();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<ReleaseEnvInput | null>(null);
  /** "save" / "test"（表单里的测试）/ "test:<环境 id>"（卡片上的测试）。 */
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [deleting, setDeleting] = useState<ReleaseEnv | null>(null);
  const envs = data?.envs ?? [];

  const run = async (kind: "save" | "test", action: () => Promise<ReleaseEnvs | string>, envId: string | null) => {
    setBusy(kind === "test" && envId ? `test:${envId}` : kind);
    setNote(null);
    try {
      const result = await action();
      if (typeof result === "string") setNote({ tone: "ok", text: result, envId });
      else {
        queryClient.setQueryData(RELEASE_ENVS_KEY, result);
        setForm(null);
      }
    } catch (e) {
      setNote({ tone: "bad", text: `${kind === "save" ? "保存" : "连接"}失败：${releaseErrorText(e)}`, envId });
    } finally {
      setBusy(null);
    }
  };
  const edit = (env: ReleaseEnv) => { setNote(null); setForm({ id: env.id, name: env.name, url: env.url, user: env.user, secret: "" }); };
  const set = (patch: Partial<ReleaseEnvInput>) => setForm((f) => (f ? { ...f, ...patch } : f));
  const remove = async (env: ReleaseEnv) => {
    setDeleting(null);
    try {
      queryClient.setQueryData(RELEASE_ENVS_KEY, await releaseEnvDelete(env.id));
    } catch (e) {
      setNote({ tone: "bad", text: `删除失败：${releaseErrorText(e)}`, envId: env.id });
    }
  };
  const noteFor = (envId: string | null) => note && note.envId === envId &&
    <span className={note.tone === "bad" ? "rl-error" : "rl-hint"} role="status">{note.text}</span>;

  return <SettingsRow id="release-envs" label="测试发版环境" layout="stack" keywords={["发版", "补丁", "重启", "密钥"]} last
    sub={envs.length === 0
      ? "配置后，补丁页出包成功会出现「提交发版」和「最近发版」。需要 NC 侧已部署发版服务，地址、用户编码和密钥向管理员索取。"
      : "密钥用 Windows 当前用户加密保存，换电脑或换账号需要重新填写。"}
    info="协议见 docs/发版服务连接器-协议说明-2026-12-23.md。请求用个人密钥做 HMAC-SHA256 签名，密钥本身不会发送。"
    control={<div className="rl-envs">
      {envs.map((env) => form?.id === env.id ? null : <div key={env.id}>
        <div className="rl-env"><Icon name="server" size={16} />
          <div className="rl-env-main"><b>{env.name}</b>
            <span>{env.url} · 用户 {env.user} · {env.hasSecret ? "密钥已保存" : <span className="rl-error">密钥未设置</span>}</span></div>
          <Button size="sm" variant="outline" disabled={!!busy || !env.hasSecret} isLoading={busy === `test:${env.id}`}
            onClick={() => void run("test", () => releaseEnvTest({ ...env, secret: null }), env.id)}>测试连接</Button>
          <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => edit(env)}>编辑</Button>
          <Button size="sm" variant="ghost" aria-label={`删除 ${env.name}`} disabled={!!busy} onClick={() => setDeleting(env)}><Icon name="trash" size={16} /></Button>
        </div>
        {noteFor(env.id)}
      </div>)}
      {form && <div className="rl-env-form" aria-label={form.id ? "编辑发版环境" : "新增发版环境"}>
        <label className="rl-field"><span>名称</span><Input placeholder="如：测试" value={form.name} onChange={(e) => set({ name: e.target.value })} /></label>
        <label className="rl-field"><span>用户编码</span><Input placeholder="NC 用户编码" spellCheck={false} value={form.user} onChange={(e) => set({ user: e.target.value })} /></label>
        <label className="rl-field rl-wide"><span>服务地址</span>
          <Input placeholder="http://主机:端口（不含 /service/patchtool）" spellCheck={false} value={form.url} onChange={(e) => set({ url: e.target.value })} /></label>
        <label className="rl-field rl-wide"><span>个人密钥</span>
          <Input type="password" autoComplete="off" placeholder={form.id ? "留空则不修改" : "保存后不再显示"} value={form.secret ?? ""}
            onChange={(e) => set({ secret: e.target.value })} /></label>
        <div className="rl-wide rl-add">
          <Button size="sm" variant="outline" isLoading={busy === "test"} disabled={!!busy} onClick={() => void run("test", () => releaseEnvTest(form), null)}>测试连接</Button>
          <Button size="sm" isLoading={busy === "save"} disabled={!!busy} onClick={() => void run("save", () => releaseEnvSave(form), null)}>保存</Button>
          <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => { setForm(null); setNote(null); }}>取消</Button>
          {noteFor(null) || <span className="rl-hint">测试连接会发一次签名的「最近发版」查询，验证地址、用户和密钥</span>}
        </div>
      </div>}
      {!form && <div><Button size="sm" variant="outline" onClick={() => { setNote(null); setForm(EMPTY); }}>
        <Icon name="plus" size={16} />添加环境</Button></div>}
      <ConfirmDialog open={!!deleting} variant="destructive" title="删除发版环境？" confirmLabel="删除"
        description={`「${deleting?.name ?? ""}」的地址、用户和已保存的密钥都会从本机删除。`}
        onCancel={() => setDeleting(null)} onConfirm={() => deleting && void remove(deleting)} />
    </div>} />;
}
