import { useState } from "react";
import { useMetaMdp, isOracleThin } from "../../hooks/useMetaMdp";
import { ENV_LABEL } from "../../lib/dbApi";
import type { MdpPreview, MdpReceipt } from "../../lib/bmfMdp";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogTitle } from "../ui/dialog";
import { Icon } from "../ui/icon";
import { TaskFeedback } from "../ui/TaskFeedback";
import "../../meta-mdp.css";

const STEPS = ["前置检查", "只读预演", "确认与回读"];

export function MetaMdpPublish({ path, ready }: { path: string; ready: boolean }) {
  const review = useMetaMdp(path);
  const [confirming, setConfirming] = useState(false);
  const { targets, targetId, studio, provider, preview, receipt, busy, error } = review;
  const target = targets.find((item) => item.id === targetId);
  const supported = !!target && target.env === "test" && isOracleThin(target);
  const canPreview = ready && supported && !!provider && !busy;
  const canPublish = canPreview && !!preview?.plan.steps.length && !receipt;
  const step = receipt ? 2 : preview ? 1 : 0;
  const feedback = {
    load: "正在读取已保存连接和发布记录…",
    studio: "正在检查 UAP Studio 兼容性…",
    target: "正在切换发布目标…",
    prepare: "正在生成官方 MDP 只读预演…",
    publish: "正在发布并回读库内登记…",
    readback: "正在重新回读库内登记…",
  };

  return (
    <section className="meta-mdp" aria-label="元数据测试发布">
      <div className="meta-mdp-toolbar">
        <ol className="meta-mdp-steps" aria-label="发布步骤">
          {STEPS.map((label, index) => (
            <li key={label} aria-current={step === index ? "step" : undefined}><span>{index + 1}</span>{label}</li>
          ))}
        </ol>
        <label className="meta-mdp-target">
          目标环境
          <select className="meta-ddl-conn" value={targetId} disabled={!!busy || targets.length === 0}
            onChange={(event) => void review.selectTarget(event.target.value)}>
            <option value="">选择已保存连接…</option>
            {targets.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} · {ENV_LABEL[item.env] ?? "其他"}{isOracleThin(item) ? " · Oracle" : ""}
              </option>
            ))}
          </select>
        </label>
        <Button size="sm" variant={preview ? "outline" : "default"} disabled={!canPreview}
          onClick={() => void review.prepare()}>
          {preview ? "重新预演" : "生成只读预演"}
        </Button>
      </div>

      <div className="meta-mdp-studio">
        <Button size="sm" variant="outline" onClick={() => void review.selectStudio()} disabled={!!busy}>
          <Icon name="folder" size={16} /> 选择 UAP Studio
        </Button>
        {studio && <span className="meta-mono" title={studio}>{studio}</span>}
        {provider && <span className="meta-note m-0">MDP 兼容 · {provider}</span>}
      </div>
      {!busy && target && !supported && (
        <div className="meta-ready is-blocked" role="status">
          <Icon name="alertTriangle" size={16} />
          <strong>{target.env === "prod" ? "生产环境已阻断" : "当前连接不支持发布"}</strong>
          <span>请选择标记为「测试」的 Oracle Thin 连接。</span>
        </div>
      )}
      {!busy && !targets.length && !error && <p className="meta-note m-0">请先在数据库页保存一条 Oracle 测试连接。</p>}
      {error && <p className="meta-error m-0" role="alert">{error}</p>}
      <TaskFeedback active={!!busy} label={busy ? feedback[busy] : ""} compact operationKey={busy ?? path} />

      {preview && (
        <div className="meta-manual">
          <div className="meta-manual-head">
            <strong>只读变更预演</strong>
            <span>{preview.component} · 版本 {preview.version} · {preview.plan.steps.length} 条语句</span>
            {!receipt && <Button size="sm" disabled={!canPublish} onClick={() => setConfirming(true)}>确认发布</Button>}
          </div>
          <p className="meta-note m-0">
            {preview.targetName} · {preview.plan.database} · {preview.plan.schema} · 库内版本 {preview.plan.versions.join("、") || "尚未登记"}
          </p>
          <pre className="meta-mdp-sql" tabIndex={0} aria-label="官方发布 SQL 和绑定值">{
            preview.plan.steps.length ? preview.plan.steps.map((statement, index) => [
              `-- 第 ${index + 1} 条`,
              statement.sql,
              ...statement.bindings.map((value) => `-- 参数 ${value}`),
            ].join("\n")).join("\n\n") : "官方发布器未生成变更语句。"
          }</pre>
        </div>
      )}
      {receipt && <MdpResult receipt={receipt} busy={!!busy} readback={() => void review.readback()} />}
      {preview && confirming && !receipt && (
        <MdpConfirm preview={preview} allowed={canPublish} onClose={() => setConfirming(false)} onConfirm={(name) => {
          setConfirming(false);
          void review.publish(name);
        }} />
      )}
    </section>
  );
}

function MdpConfirm({ preview, allowed, onClose, onConfirm }: {
  preview: MdpPreview; allowed: boolean; onClose: () => void; onConfirm: (name: string) => void;
}) {
  const [name, setName] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  return (
    <Dialog open onClose={onClose} ariaLabel="确认测试环境发布">
      <DialogHeader><DialogTitle>确认测试环境发布</DialogTitle></DialogHeader>
      <p className="meta-note">{preview.targetName} · {preview.plan.database} · {preview.plan.schema}</p>
      <p className="meta-note">将执行预演中的 {preview.plan.steps.length} 条语句并提交元数据登记。</p>
      <label className="meta-ddl-ack">
        <input type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} />
        已核对测试目标和预演清单
      </label>
      <label className="meta-mdp-name">
        输入组件名 {preview.component}
        <input className="meta-export-input" value={name} onChange={(event) => setName(event.target.value)} spellCheck={false} />
      </label>
      <div className="meta-mdp-confirm-actions">
        <Button size="sm" variant="outline" onClick={onClose}>返回预演</Button>
        <Button size="sm" disabled={!allowed || !acknowledged || name.trim() !== preview.component}
          onClick={() => onConfirm(name)}>发布并回读</Button>
      </div>
    </Dialog>
  );
}

function MdpResult({ receipt, busy, readback }: { receipt: MdpReceipt; busy: boolean; readback: () => void }) {
  const verified = receipt.readback?.verified === true;
  const completed = receipt.total > 0 && receipt.applied === receipt.total;
  const rolledBack = receipt.status === "rolledBack";
  const text = verified
    ? "库内登记已核验"
    : receipt.status === "unknown" ? "发布结果待确认"
    : completed ? "发布已提交，库内登记待核验" : rolledBack ? "发布已回滚" : "发布未完整执行";
  return (
    <div className="meta-mdp-result">
      <div className={`meta-ready ${verified ? "is-ready" : "is-blocked"}`} role="status">
        <Icon name={verified ? "check" : "alertTriangle"} size={16} />
        <strong>{text}</strong>
        {receipt.status !== "unknown" && <span>{receipt.applied} / {receipt.total} 条语句</span>}
        {!verified && !rolledBack && <Button size="sm" variant="outline" disabled={busy} onClick={readback}>重新回读</Button>}
      </div>
      {receipt.readback && <p className="meta-note m-0">
        {receipt.readback.database} · {receipt.readback.schema} · 库内版本 {receipt.readback.versions.join("、") || "尚未登记"}
      </p>}
      {receipt.message && !verified && <p className="meta-error m-0">{receipt.message}</p>}
      {!rolledBack && <p className="meta-note m-0">运行时缓存和 VO 读取可按下方手册核验。</p>}
    </div>
  );
}
