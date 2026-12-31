import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { InlineNotice } from "../ui/notice";
import { SettingsChoice } from "../ui/SettingsChoice";
import { SERVERS_KEY, forgetDirs } from "../../hooks/useFtp";
import { releaseErrorText } from "../../lib/release";
import { pickFolder, pickFolderError } from "../../lib/folderPicker";
import {
  DEFAULT_PORT, ftpServerSave, ftpServerTest, hasPassword, renderSuffix,
  type FtpEncoding, type FtpProtocol, type FtpQuickTarget, type FtpServer, type FtpServerInput,
} from "../../lib/ftp";

type Form = Omit<FtpServerInput, "id" | "port" | "password"> & { port: string; password: string };

/**
 * 添加 / 编辑 FTP 环境。密码留空 = 保留已保存的；保存后加密存在本机配置里。
 * 「测试连接」遇到没确认过的服务器指纹时弹窗核对，信任后记在表单里、随保存写入。
 */
export function FtpServerDialog({ server, onClose }: { server: FtpServer | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState<Form>({
    name: server?.name ?? "", protocol: server?.protocol ?? "sftp", host: server?.host ?? "", port: String(server?.port ?? 22),
    user: server?.user ?? "", password: "", root: server?.root ?? "/", localDir: server?.localDir ?? "", encoding: server?.encoding ?? "auto",
    uploadSuffix: server?.uploadSuffix ?? "", todayDir: server?.todayDir ?? true, quickTarget: server?.quickTarget ?? "today", fingerprint: server?.fingerprint ?? null,
  });
  const [busy, setBusy] = useState<"test" | "save" | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [trust, setTrust] = useState<{ fingerprint: string; changed: boolean } | null>(null);
  // 端口不合法时传 0，由后端报中文提示；超出 u16 会在反序列化时报英文错误
  const port = (f: Form) => { const n = Number(f.port); return Number.isInteger(n) && n > 0 && n <= 65535 ? n : 0; };
  const input = (f: Form): FtpServerInput => ({ ...f, id: server?.id ?? null, port: port(f), password: f.password || null });
  // 换了协议、主机或端口就是另一台服务器：只有改回原来的地址才沿用已确认的指纹
  const change = (patch: Partial<Form>) => {
    setTrust(null);
    setResult(null);
    setForm((prev) => {
      const next = { ...prev, ...patch };
      if (!("protocol" in patch || "host" in patch || "port" in patch)) return next;
      const same = server && server.protocol === next.protocol && server.host === next.host.trim() && String(server.port) === next.port;
      return { ...next, fingerprint: same ? server.fingerprint : null };
    });
  };
  const test = async (f: Form) => {
    setBusy("test");
    setResult(null);
    try {
      const r = await ftpServerTest(input(f));
      if (r.status === "ok") setResult({ ok: true, text: r.text });
      else setTrust(r);
    } catch (e) {
      setResult({ ok: false, text: releaseErrorText(e) });
    } finally {
      setBusy(null);
    }
  };
  const save = async () => {
    setBusy("save");
    setResult(null);
    try {
      const config = await ftpServerSave(input(form));
      if (server) forgetDirs(qc, server.id);
      qc.setQueryData(SERVERS_KEY, config);
      onClose();
    } catch (e) {
      setResult({ ok: false, text: releaseErrorText(e) });
      setBusy(null);
    }
  };
  const field = (key: "name" | "host" | "port" | "user" | "password" | "root" | "uploadSuffix", label: string, hint?: string) => <label className="flex flex-col gap-1 text-sm">{label}
    <Input type={key === "password" ? "password" : "text"} value={form[key]} spellCheck={false} autoComplete="off" disabled={!!busy}
      inputMode={key === "port" ? "numeric" : undefined} onChange={(e) => change({ [key]: e.target.value })} />
    {hint && <span className="text-xs text-muted-foreground">{hint}</span>}</label>;
  const title = server ? "编辑上线项目" : "添加上线项目";
  // 点遮罩不关：填到一半点偏了会丢掉表单（含密码）
  return <Modal open closeOnOverlay={false} onClose={busy ? () => {} : onClose} ariaLabel={title} className="modal-surface rounded-2xl">
    <div className="flex max-h-[90vh] w-[var(--w-modal-sm)] max-w-[calc(100vw-32px)] flex-col">
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto p-5">
        <h2 className="text-base font-medium">{title}</h2>
        {field("name", "上线项目", "如「采购系统」，每个项目使用独立的上线目录")}
        <div className="flex items-center justify-between text-sm">协议
          <SettingsChoice label="协议" value={form.protocol} disabled={!!busy}
            options={[{ value: "ftp", label: "FTP" }, { value: "ftps", label: "FTPS" }, { value: "sftp", label: "SFTP" }]}
            onChange={(v) => {
              const protocol = v as FtpProtocol;
              // 端口还是旧协议的默认值时跟着换；手填过的不动
              change({ protocol, ...(form.port === String(DEFAULT_PORT[form.protocol]) ? { port: String(DEFAULT_PORT[protocol]) } : {}) });
            }} />
        </div>
        {form.protocol === "ftp" && <InlineNotice variant="warning">普通 FTP 不加密：账号、密码和补丁包都是明文传输，也无法确认连上的是不是真服务器。服务器支持时请选 FTPS 或 SFTP。</InlineNotice>}
        <div className="grid grid-cols-[minmax(0,1fr)_96px] gap-2">{field("host", "主机")}{field("port", "端口")}</div>
        {field("user", "用户名")}
        {field("password", "密码", `${server && hasPassword(server) ? "同一服务器和账号可留空保留密码；" : ""}用 Windows 当前用户加密保存，换电脑或换账号要重新填`)}
        {field("root", "上线根目录", "正式提交会在此目录下按日期自动建文件夹，如 /patch/2026-12-31")}
        <details className="text-sm"><summary className="cursor-pointer">文件管理选项</summary>
        <div className="flex flex-col gap-3 pt-3">
        <div className="flex flex-col gap-1 text-sm">本地默认目录
          <div className="flex gap-2">
            <Input aria-label="本地默认目录" value={form.localDir} placeholder="不填 = 用户目录" spellCheck={false} autoComplete="off" disabled={!!busy}
              onChange={(e) => change({ localDir: e.target.value })} />
            <Button variant="outline" className="shrink-0" disabled={!!busy} onClick={() => void pickFolder({ title: "选择本地默认目录", defaultPath: form.localDir || undefined })
              .then((d) => d && change({ localDir: d }), (e) => setResult({ ok: false, text: pickFolderError(e) }))}>选择…</Button>
          </div>
          <span className="text-xs text-muted-foreground">第一次打开这个 FTP 时左栏进入的目录，左栏的「默认目录」和「今天」按钮也用它</span>
        </div>
        <div className="flex items-start justify-between gap-3 text-sm">
          <div className="flex flex-col gap-1">启用今天目录
            <span className="text-xs text-muted-foreground">开启：两栏工具栏显示「今天」按钮，进入「默认目录/年-月-日」（如 /patch/2026-12-30，没有就自动建），一键上传目录可以选「今天目录」。关闭：不显示「今天」按钮，一键上传不能选今天目录。</span>
          </div>
          <Switch ariaLabel="启用今天目录" checked={form.todayDir} disabled={!!busy} onChange={(todayDir) => change({ todayDir, ...(!todayDir && form.quickTarget === "today" ? { quickTarget: "home" } : {}) })} />
        </div>
        <div className="flex flex-col gap-1 text-sm">
          <div className="flex items-center justify-between">一键上传目录
            <SettingsChoice label="一键上传目录" value={form.quickTarget} disabled={!!busy}
              options={[...(form.todayDir ? [{ value: "today", label: "今天目录" }] : []), { value: "home", label: "默认目录" }, { value: "current", label: "当前目录" }]}
              onChange={(v) => change({ quickTarget: v as FtpQuickTarget })} />
          </div>
          <span className="text-xs text-muted-foreground">文件管理拖放区传到哪里：今天目录 = 默认目录/年-月-日（要先启用今天目录）；默认目录 = 上面填的默认目录；当前目录 = 右栏正在看的目录</span>
        </div>
        {field("uploadSuffix", "上传文件名后缀", form.uploadSuffix
          ? `上传时加在扩展名前，如 补丁${renderSuffix(form.uploadSuffix)}.zip`
          : "不填 = 不改名。如 _张三_YYYY-MM-DD，上传时加在每个文件的扩展名前；YYYY MM DD HH mm ss 换成当前时间")}
        </div></details>
        {form.protocol !== "sftp" && <div className="flex items-center justify-between text-sm">文件名编码
          <SettingsChoice label="文件名编码" value={form.encoding} disabled={!!busy}
            options={[{ value: "auto", label: "自动" }, { value: "utf8", label: "UTF-8" }, { value: "gbk", label: "GBK" }]}
            onChange={(v) => change({ encoding: v as FtpEncoding })} />
        </div>}
        {form.protocol !== "ftp" && <p className="text-xs text-muted-foreground">
          {form.fingerprint ? `服务器指纹已确认：${form.fingerprint}` : "服务器指纹还没确认：点「测试连接」核对后信任，否则不能上传"}</p>}
        {result && <InlineNotice variant={result.ok ? "success" : "error"}>{result.text}</InlineNotice>}
        {/* 指纹核对放在弹窗里，不再叠一层弹窗：柔光玻璃风格下叠两层会透出下面的表单文字 */}
        {trust && <InlineNotice variant={trust.changed ? "error" : "warning"}>
          <div className="flex flex-col gap-2" ref={(el) => el?.scrollIntoView({ block: "nearest" })}>
            <b>{trust.changed ? "服务器指纹变了" : "确认服务器指纹"}</b>
            <span>{trust.changed
              ? "和上次确认的不一样：可能是服务器重装过，也可能连到了冒充的服务器。请先向服务器管理员核对："
              : `第一次连接（${form.host}:${form.port}）。请向服务器管理员核对指纹，一致再信任：`}</span>
            <code className="break-all rounded-md bg-muted px-3 py-2 text-xs">{trust.fingerprint}</code>
            <span className="text-xs">信任后点「保存」才会记住；以后指纹变了会拒绝连接。</span>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="outline" onClick={() => setTrust(null)}>不信任</Button>
              <Button size="sm" onClick={() => {
                const next = { ...form, fingerprint: trust.fingerprint };
                setForm(next);
                setTrust(null);
                void test(next);
              }}>信任并继续</Button>
            </div>
          </div>
        </InlineNotice>}
      </div>
      <div className="flex shrink-0 justify-end gap-2 border-t px-5 py-3">
        <Button variant="ghost" isLoading={busy === "test"} loadingText="测试中…" disabled={!!busy || !!trust} onClick={() => void test(form)}>测试连接</Button>
        <Button variant="outline" disabled={!!busy} onClick={onClose}>取消</Button>
        <Button isLoading={busy === "save"} disabled={!!busy || !!trust} onClick={() => void save()}>保存</Button>
      </div>
    </div>
  </Modal>;
}
