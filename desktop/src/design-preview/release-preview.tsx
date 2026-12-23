import { useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Icon } from "../components/ui/icon";
import { SettingsRow } from "../components/ui/SettingsRow";
import { applyTheme, getStoredTheme, toggleTheme } from "../lib/theme";
import "../index.css";
import "../patch.css";
import "../release.css";
import "./release-preview.css";

/**
 * 发版服务连接器设计稿（Issue #2）。按钮、输入框、设置行、补丁页横幅与页签都是真实组件或真实类名，
 * 数据全是模拟的，不调任何后端。对话框平铺展示（不走 Modal 遮罩），方便一页对照所有状态。
 */
const ZIP = "D:\\patches\\7691_库存借出跨组织改造_20261223.zip";
const SCOPES = ["两套系统", "仅主系统", "仅副系统"];
const ROWS = [
  { file: "7691_库存借出跨组织改造_20261223.zip", scope: 0, q: "7691", tester: "李四", note: "" },
  { file: "7702_采购入库批次校验_20261222.zip", scope: 1, q: "7702", tester: "王五", note: "先于 7691 执行" },
];
const BILLS = [
  { code: "FB2026122300012", time: "2026-12-23 11:02", status: "已发版上线", tone: "ok", memo: "库存借出跨组织改造", rows: [
    { no: 10, files: "7691_库存借出跨组织改造_20261223.zip", scope: "两套系统", q: "7691", tester: "李四", state: "执行成功", tone: "ok", fail: "" }] },
  { code: "FB2026122200007", time: "2026-12-22 17:40", status: "审批通过", tone: "", memo: "采购入库批次校验；修复拉单空指针", rows: [
    { no: 10, files: "7702_采购入库批次校验_20261222.zip", scope: "仅主系统", q: "7702", tester: "王五", state: "执行成功", tone: "ok", fail: "" },
    { no: 20, files: "7703_拉单空指针_20261222.zip", scope: "仅副系统", q: "7703", tester: "王五", state: "执行失败", tone: "bad", fail: "副系统无返回（网络不通或超时）" }] },
  { code: "FB2026122100003", time: "2026-12-21 09:15", status: "审批不通过", tone: "bad", memo: "试运行包", rows: [] },
];

function Section({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  return <section className="rp-section"><h2>{title}</h2><p className="rp-note">{note}</p>{children}</section>;
}

function DialogShell({ title, children, wide }: { title: string; children: ReactNode; wide?: boolean }) {
  return <div role="dialog" aria-label={title} className={`ui-surface modal-surface rp-static rounded-[var(--r-card)] p-5 ${wide ? "w-[var(--w-modal-lg)]" : "w-[var(--w-modal-sm)]"}`}>
    <div className="mb-4 flex items-center justify-between"><h3 className="text-base font-semibold">{title}</h3>
      <Button variant="ghost" size="icon" aria-label="关闭"><Icon name="close" size={16} /></Button></div>
    {children}
  </div>;
}

/** ① 出包成功横幅：只在 BuildBanner 末尾加「提交发版…」，未配置发版环境时不渲染这个按钮。 */
function Banner() {
  return <div className="pk-banner" data-tone="ok"><Icon name="check" size={16} />
    <span>已生成 <b>{ZIP}</b>（38 个 zip 条目，含目录 · 4 java · 6 class）</span>
    <span className="pk-sp" />
    <button type="button" className="pk-link">打开位置</button>
    <button type="button" className="pk-link"><Icon name="upload" size={16} />提交发版…</button>
  </div>;
}

/** ② 重启等待：后端任务推 release:wait 事件，前端只显示。一个目标一段。 */
function WaitBanners() {
  return <>
    <div className="pk-banner" data-tone="warn"><Icon name="refresh" size={16} className="animate-spin" />
      <span>测试环境重启中 · 主系统：已停止，等待启动 1 分 12 秒 · 副系统：等待停止 0 分 15 秒</span>
      <span className="pk-sp" /><button type="button" className="pk-link">停止等待</button></div>
    <div className="pk-banner" data-tone="ok"><Icon name="check" size={16} />
      <span>测试环境已重启 · 主系统用时 3 分 41 秒 · 副系统用时 3 分 55 秒</span>
      <span className="pk-sp" /><button type="button" className="pk-link">知道了</button></div>
    <div className="pk-banner" data-tone="bad"><Icon name="alertTriangle" size={16} />
      <span>副系统 2 分钟内没有停止，可能没有重启；请到服务器上确认</span>
      <span className="pk-sp" /><button type="button" className="pk-link">知道了</button></div>
  </>;
}

function EnvSelect({ value = "测试" }: { value?: string }) {
  return <select className="rl-control" aria-label="发版环境" defaultValue={value}><option>测试</option><option>生产</option></select>;
}

/** ③ 提交发版对话框（Modal · --w-modal-lg）。 */
function SubmitDialog({ state }: { state: "edit" | "busy" | "error" }) {
  const busy = state === "busy";
  return <DialogShell title="提交发版" wide>
    <div className="rl-form">
      <label className="rl-field"><span>发版环境</span><EnvSelect /></label>
      <div className="rl-field"><span>补丁包（{ROWS.length}）</span>
        <table className="rl-table"><colgroup><col /><col style={{ width: 116 }} /><col style={{ width: 92 }} /><col style={{ width: 84 }} /><col style={{ width: 130 }} /><col style={{ width: 32 }} /></colgroup>
          <thead><tr><th>文件</th><th>范围</th><th>问题清单号</th><th>测试人</th><th>备注</th><th /></tr></thead>
          <tbody>{ROWS.map((row, i) => <tr key={row.file}>
            <td className="rl-file" title={row.file}>{row.file}</td>
            <td><select className="rl-control" aria-label="部署范围" defaultValue={SCOPES[row.scope]} disabled={busy}>{SCOPES.map(s => <option key={s}>{s}</option>)}</select></td>
            <td><input className="rl-control" aria-label="问题清单号" defaultValue={row.q} disabled={busy} /></td>
            <td><input className="rl-control" aria-label="测试人" defaultValue={row.tester} disabled={busy} /></td>
            <td><input className="rl-control" aria-label="备注" defaultValue={row.note} disabled={busy} /></td>
            <td>{i > 0 && <Button variant="ghost" size="icon" aria-label="移除" disabled={busy}><Icon name="trash" size={16} /></Button>}</td>
          </tr>)}</tbody></table>
        <div className="rl-add"><button type="button" className="pk-link" disabled={busy}><Icon name="plus" size={16} />添加已有补丁包…</button>
          <span className="rp-note" style={{ margin: 0 }}>默认带刚出的这一包；可从输出目录再选几个 zip</span></div>
      </div>
      <label className="rl-field"><span>发版说明</span>
        <textarea className="rl-control" defaultValue="库存借出跨组织改造；采购入库批次校验" disabled={busy} /></label>
      <label className="rl-check"><input type="checkbox" defaultChecked disabled={busy} />
        <span>打完补丁后发版上线并重启测试环境<small>是否允许重启由服务端决定，生产环境会拒绝；重启期间可以继续工作，完成后弹通知</small></span></label>
      {state === "error" && <div className="rl-result" data-tone="bad" role="alert"><Icon name="alertTriangle" size={16} />
        <span>提交失败：签名校验失败，请核对设置里「发版环境 · 测试」的用户编码与密钥</span></div>}
    </div>
    <div className="rl-foot"><Button variant="outline" disabled={busy}>取消</Button>
      <Button isLoading={busy} loadingText="上传中"><Icon name="upload" size={16} />{state === "error" ? "重新提交" : "提交发版"}</Button></div>
  </DialogShell>;
}

/** ④ 提交成功：对话框换成结果页，原样显示服务端 msg。 */
function ResultDialog() {
  return <DialogShell title="提交发版" wide>
    <div className="rl-result" data-tone="ok" role="status"><Icon name="check" size={16} />
      <span>{"发版单 FB2026122300012 已创建并自动审批\n10 行：执行成功\n20 行：执行成功\n已发版上线，已发出重启命令"}</span></div>
    <p className="rp-note" style={{ marginTop: 10 }}>重启进度显示在补丁页顶部，可以关闭本窗口。</p>
    <div className="rl-foot"><Button variant="outline">查看最近发版</Button><Button>关闭</Button></div>
  </DialogShell>;
}

/** ⑤ 「最近发版」：补丁页右侧第 4 个页签，只读；展开时拉一次，不轮询。 */
function RecentTab({ empty }: { empty?: boolean }) {
  const [open, setOpen] = useState<string | null>(BILLS[1].code);
  return <div className="pk-right rl-panel">
    <div className="pk-tabs">
      <button type="button" className="pk-tab"><Icon name="package" size={16} />落位预览</button>
      <button type="button" className="pk-tab"><Icon name="file" size={16} />CHANGES.md</button>
      <button type="button" className="pk-tab"><Icon name="database" size={16} />表结构核对</button>
      <button type="button" className="pk-tab" data-on><Icon name="history" size={16} />最近发版</button>
    </div>
    <div className="rl-panel-head"><span>环境</span><div style={{ width: 110 }}><EnvSelect /></div>
      <span className="rp-note" style={{ margin: 0 }}>我提交的最近 10 张 · 11:05 更新</span><span className="pk-sp" />
      <button type="button" className="pk-btn"><Icon name="power" size={16} />重启测试环境…</button>
      <button type="button" className="pk-btn"><Icon name="refresh" size={16} />刷新</button></div>
    {empty ? <div className="rl-empty">还没有发版单。出包后点横幅里的「提交发版…」开始。</div>
      : BILLS.map(bill => <div key={bill.code} className="rl-bill">
        <button type="button" className="rl-bill-head" aria-expanded={open === bill.code} onClick={() => setOpen(open === bill.code ? null : bill.code)}>
          <Icon name={open === bill.code ? "chevronDown" : "chevronRight"} size={16} />
          <code>{bill.code}</code><span className="rl-tag" data-tone={bill.tone}>{bill.status}</span>
          <span className="rl-bill-memo" title={bill.memo}>{bill.memo}</span><span className="rp-note" style={{ margin: 0 }}>{bill.time}</span>
        </button>
        {open === bill.code && <div className="rl-bill-body">{bill.rows.length === 0 ? <p className="rp-note">这张单子没有补丁行</p> :
          <table className="rl-table"><colgroup><col style={{ width: 44 }} /><col /><col style={{ width: 84 }} /><col style={{ width: 80 }} /><col style={{ width: 64 }} /><col style={{ width: 76 }} /><col style={{ width: "28%" }} /></colgroup>
            <thead><tr><th>行号</th><th>补丁包</th><th>范围</th><th>问题单号</th><th>测试人</th><th>执行状态</th><th>失败原因</th></tr></thead>
            <tbody>{bill.rows.map(row => <tr key={row.no}><td>{row.no}</td><td className="rl-file">{row.files}</td><td>{row.scope}</td><td>{row.q}</td><td>{row.tester}</td>
              <td><span className="rl-tag" data-tone={row.tone}>{row.state}</span></td><td className={row.fail ? "rl-error" : undefined}>{row.fail || "—"}</td></tr>)}</tbody></table>}
        </div>}
      </div>)}
  </div>;
}

/** ⑥ 重启测试环境（Dialog · sm）。 */
function RestartDialog() {
  return <DialogShell title="重启测试环境？">
    <div className="rl-form">
      <p className="text-sm">会用服务端配置的脚本停止并重新启动 NC，期间测试环境不可用。有发版行正在执行时服务端会拒绝。</p>
      <div className="rl-field"><span>重启哪些系统</span>
        {["两套系统", "仅主系统", "仅副系统"].map((label, i) => <label key={label} className="rl-check"><input type="radio" name="rl-target" defaultChecked={i === 0} />{label}</label>)}</div>
    </div>
    <div className="rl-foot"><Button variant="outline">取消</Button><Button variant="destructive"><Icon name="power" size={16} />重启</Button></div>
  </DialogShell>;
}

/** ⑦ 设置 · 发版环境：始终可见；密钥只显示是否已保存。 */
function EnvSettings({ empty }: { empty?: boolean }) {
  return <div className="rp-frame" style={{ padding: "0 16px", maxWidth: 760 }}>
    <SettingsRow id="release-envs" label="发版环境" layout="stack" keywords={["发版", "补丁", "重启", "密钥"]}
      sub={empty ? "配置后，补丁页出包成功会出现「提交发版」和「最近发版」。需要 NC 侧已部署发版服务，地址、用户编码和密钥向管理员索取。" : "密钥用 Windows 当前用户加密保存，换电脑或换账号需要重新填写。"}
      info="协议见 docs/发版服务连接器-协议说明-2026-12-23.md。请求用个人密钥做 HMAC-SHA256 签名，密钥本身不会发送。"
      control={<div className="rl-envs">
        {!empty && <>
          <div className="rl-env"><Icon name="server" size={16} /><div className="rl-env-main"><b>测试</b><span>http://192.0.2.10:8080 · 用户 dev01 · 密钥已保存</span></div>
            <Button size="sm" variant="outline">测试连接</Button><Button size="sm" variant="ghost">编辑</Button><Button size="sm" variant="ghost" aria-label="删除"><Icon name="trash" size={16} /></Button></div>
          <div className="rl-env"><Icon name="server" size={16} /><div className="rl-env-main"><b>生产</b><span>http://192.0.2.20:8080 · 用户 dev01 · <span className="rl-error">密钥未设置</span></span></div>
            <Button size="sm" variant="outline">测试连接</Button><Button size="sm" variant="ghost">编辑</Button><Button size="sm" variant="ghost" aria-label="删除"><Icon name="trash" size={16} /></Button></div>
        </>}
        <div className="rl-env-form" aria-label="新增发版环境">
          <label className="rl-field"><span>名称</span><Input placeholder="如：测试" defaultValue={empty ? "" : "预发布"} /></label>
          <label className="rl-field"><span>用户编码</span><Input placeholder="NC 用户编码" /></label>
          <label className="rl-field rl-wide"><span>服务地址</span><Input placeholder="http://主机:端口（不含 /service/patchtool）" spellCheck={false} /></label>
          <label className="rl-field rl-wide"><span>个人密钥</span><Input type="password" placeholder="保存后不再显示" autoComplete="off" /></label>
          <div className="rl-wide rl-add"><Button size="sm" variant="outline">测试连接</Button><Button size="sm">保存</Button><Button size="sm" variant="ghost">取消</Button>
            <span className="rp-note" style={{ margin: 0 }}>测试连接会发一次签名的「最近发版」查询，验证地址、用户和密钥</span></div>
        </div>
        {!empty && <button type="button" className="pk-link" style={{ alignSelf: "flex-start" }}><Icon name="plus" size={16} />添加环境</button>}
      </div>} last />
  </div>;
}

function Preview() {
  return <main className="rp-page">
    <h1>发版服务连接器 · 设计稿</h1>
    <p className="rp-intro">对应 Issue #2。按钮、输入框、设置行是真实组件，补丁页横幅与页签用 patch.css 的真实类名；数据均为模拟。对话框平铺展示便于对照。</p>
    <div className="rp-bar"><Button variant="outline" size="sm" onClick={toggleTheme}>切换主题</Button></div>

    <Section title="① 补丁页 · 出包成功横幅" note="只在现有 BuildBanner 末尾加「提交发版…」。设置里一个发版环境都没配时不显示这个按钮，横幅与现在完全一样。">
      <div className="rp-frame"><Banner /></div>
    </Section>

    <Section title="② 提交发版对话框" note="填写 → 上传中（全部输入禁用）→ 失败时原样显示服务端 msg 并可重新提交；成功后换成结果页。范围必选，至少 1 个包。">
      <div className="rp-dialogs"><SubmitDialog state="edit" /><SubmitDialog state="busy" /><SubmitDialog state="error" /><ResultDialog /></div>
    </Section>

    <Section title="③ 重启等待（补丁页顶部横幅）" note="后端任务每 3 秒探测一次，先测到停止再测到启动才算完成；2 分钟没停止提示可能未重启，最多等 15 分钟。窗口不在前台时完成用托盘通知。">
      <div className="rp-frame"><WaitBanners /></div>
    </Section>

    <Section title="④ 补丁页 · 「最近发版」页签" note="右侧现有三个页签后加第 4 个，未配置发版环境时不显示。只读；切到本页签时拉一次，另有手动刷新与提交成功后刷新，不轮询。点单号展开行。">
      <div className="rp-frame" style={{ maxWidth: 980 }}><RecentTab /></div>
      <div className="rp-frame" style={{ maxWidth: 980, marginTop: 12 }}><RecentTab empty /></div>
    </Section>

    <Section title="⑤ 重启测试环境" note="从「最近发版」页签右上角进入；确认后进入 ③ 的等待横幅。是否允许重启由服务端决定，客户端不按环境名猜。">
      <div className="rp-dialogs"><RestartDialog /></div>
    </Section>

    <Section title="⑥ 设置 · NC 环境 · 发版环境" note="放在「NC 环境」分类末尾，始终可见。上：已配置两个环境并正在新增；下：未配置时的引导。">
      <EnvSettings />
      <div style={{ height: 12 }} />
      <EnvSettings empty />
    </Section>
  </main>;
}

applyTheme(getStoredTheme());
createRoot(document.getElementById("root")!).render(<Preview />);
