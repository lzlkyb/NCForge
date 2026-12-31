import { useState, useEffect, useRef } from "react";
import type { ReleaseDraft } from "../../hooks/useReleaseDraft";
import type { ReleaseEnv } from "../../lib/release";
import { ReleasePackages, ReleaseTargets } from "./ReleasePackages";
import { Icon } from "../ui/icon";
import { Button } from "../ui/button";

export function RestartHint() {
  return (
    <p className="rw-restart-hint" role="status">
      <Icon name="alertTriangle" />
      重启期间测试环境暂时不可用，生产环境会拒绝重启请求。
    </p>
  );
}

function ReleaseAction({ draft: { restart, patch } }: { draft: ReleaseDraft }) {
  return (
    <section className="rw-action">
      <h3 id="rw-action-title">打完补丁后怎么处理？</h3>
      <div className="rw-cards" role="radiogroup" aria-labelledby="rw-action-title">
        {[false, true].map((reboot) => (
          <label key={String(reboot)}>
            <input type="radio" name="rw-restart" checked={restart === reboot} onChange={() => patch({ restart: reboot })} />
            <Icon name={reboot ? "refresh" : "upload"} size={20} />
            <span>
              <b>{reboot ? "发版并重启" : "仅发版"}</b>
              <small>{reboot ? "自动上线并重启测试服务" : "不重启服务"}</small>
            </span>
            <i>{restart === reboot && <Icon name="check" />}</i>
          </label>
        ))}
      </div>
      {restart && <RestartHint />}
    </section>
  );
}

function SendOptions({ draft: { serial, patch } }: { draft: ReleaseDraft }) {
  const [more, setMore] = useState(false);
  const options = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (more) options.current?.scrollIntoView?.({ block: "nearest" });
  }, [more]);
  return (
    <>
      <button className="rw-more" aria-expanded={more} onClick={() => setMore(!more)}>
        <Icon name={more ? "chevronDown" : "chevronRight"} />
        高级设置
        <small>{serial ? "按顺序发送" : "同时发送"}</small>
      </button>
      {more && (
        <div className="rw-options" ref={options}>
          发送方式
          <label>
            <input name="rw-mode" type="radio" checked={!serial} onChange={() => patch({ serial: false })} />
            同时发送
          </label>
          <label>
            <input name="rw-mode" type="radio" checked={serial} onChange={() => patch({ serial: true })} />
            按顺序发送
          </label>
        </div>
      )}
    </>
  );
}

export function ReleaseForm({
  draft,
  envs,
  hover,
  review,
}: {
  draft: ReleaseDraft;
  envs: ReleaseEnv[];
  hover: boolean;
  review: () => void;
}) {
  const { rows, targets, busy, picking, patch, memo, problem, error } = draft;
  const packages = <ReleasePackages key="packages" draft={draft} envs={envs} hover={hover} />;
  const many = rows.length > 1;
  return (
    <fieldset className="rw-form" disabled={busy || picking}>
      <div className="rw-form-body">
        {/* 多包时先显示汇总范围与重启方式，键盘顺序与视觉顺序一致。 */}
        {!many && packages}
        <ReleaseTargets draft={draft} envs={envs} />
        <ReleaseAction draft={draft} />
        {many && packages}
        <div className="rw-memo">
          <h3><label htmlFor="rw-memo">发版说明</label></h3>
          <textarea id="rw-memo" placeholder="这次发版改了什么？" value={memo} onChange={(e) => patch({ memo: e.target.value })} />
        </div>
        {targets.length > 1 && <SendOptions draft={draft} />}
      </div>
      <footer className="rw-line">
        {(problem || error) && (
          <p role="alert" className="rw-error">
            {problem || error}
          </p>
        )}
        <span>
          {rows.length} 个补丁包 · {targets.length} 个环境
          <strong data-restart={draft.restart || undefined}>{draft.restart ? "发版并重启" : "仅发版"}</strong>
        </span>
        <Button size="lg" disabled={!targets.length || !!problem} isLoading={busy} loadingText="提交中" onClick={review}>
          下一步，核对
          <Icon name="chevronRight" />
        </Button>
      </footer>
    </fieldset>
  );
}
