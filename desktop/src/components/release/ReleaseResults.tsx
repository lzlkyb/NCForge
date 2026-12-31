import type { ReleaseDraft } from "../../hooks/useReleaseDraft";
import { baseName } from "../../lib/workspace";
import { Button } from "../ui/button";
import { Icon } from "../ui/icon";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { RestartHint } from "./ReleaseForm";

/** 环境没有生产标记，不能从名称推断安全性。所有提交都列出实际分组供用户核对。 */
export function ReleaseReview({ draft, close }: { draft: ReleaseDraft; close: () => void }) {
  const { targets, sending, results, restart } = draft;
  const confirmLabel = (results ? "确认重试" : "确认发版") + (restart ? "并重启" : "");
  return (
    <ConfirmDialog
      title={results ? "仅重试以下环境？" : confirmLabel + "？"}
      variant={restart ? "destructive" : "default"}
      description={targets.length > 1 && `请逐一核对 ${targets.length} 个环境及其补丁包，可滚动查看完整列表。`}
      confirmDisabled={!!draft.problem || !targets.length}
      cancelLabel={results ? "返回结果" : "返回修改"}
      confirmLabel={confirmLabel}
      onCancel={close}
      onConfirm={() => {
        close();
        void draft.submit();
      }}
    >
      <div className="rw-verify">
        {targets.map((e) => (
          <section key={e.id}>
            <b>{e.name}</b>
            <small>{e.url}</small>
            {sending
              .filter((r) => r.envId === null || r.envId === e.id)
              .map((r) => (
                <p key={r.path} title={r.path}>
                  <Icon name="package" />
                  {baseName(r.path)}
                </p>
              ))}
          </section>
        ))}
      </div>
      <div className="rw-check-action">
        <span>发版后操作</span>
        <b><Icon name={restart ? "refresh" : "upload"} />{restart ? "部署补丁并重启测试服务" : "不重启服务"}</b>
      </div>
      {restart && <RestartHint />}
    </ConfirmDialog>
  );
}

export function ReleaseResults({
  draft,
  promote,
  view,
  review,
}: {
  draft: ReleaseDraft;
  promote: () => void;
  view: (env?: string) => void;
  review: () => void;
}) {
  const { results, busy, problem, error, sending } = draft;
  if (!results) return null;
  const passed = results.filter((r) => r.ok).length;
  const ok = passed === results.length;
  const canPromote = ok && results.some(r => r.artifacts?.length);
  const unknown = results.some((r) => r.uncertain);
  return (
    <section className="rw-result" aria-live="polite">
      <div className={"rw-symbol" + (!ok ? " warn" : "")}>
        <Icon name={ok ? "check" : "alertTriangle"} size={24} />
      </div>
      <h2>{ok ? "发版单已提交" : passed ? "部分环境已提交" : unknown ? "提交结果待确认" : "提交失败"}</h2>
      <p>
        {unknown
          ? "待确认的环境可能已建单，请先查看发版记录，避免重复提交。"
          : ok
            ? "已向 " + passed + " 个环境提交，请查看发版记录，确认测试通过后再提交上线。"
            : "仅可重试明确提交失败的环境。"}
      </p>
      <div className="rw-list">
        {results.map((r) => (
          <button key={r.envId} className="rw-receipt" disabled={busy || (!r.ok && !r.uncertain)} onClick={() => view(r.envId)}>
            <b>{r.name}</b>
            <span className="rw-status" data-tone={r.ok ? "ok" : r.uncertain ? "warn" : "bad"}>
              <i />
              {r.ok ? "已提交" : r.uncertain ? "待确认" : "提交失败"}
            </span>
            <span>{r.msg}</span>
            {(r.ok || r.uncertain) && <Icon name="chevronRight" />}
          </button>
        ))}
      </div>
      {(error || problem) && (
        <p role="alert" className="rw-error">
          {problem || error}
        </p>
      )}
      <div className="rw-actions">
        <Button variant="outline" disabled={busy} onClick={() => view()}>
          查看发版记录
        </Button>
        <Button variant={canPromote || sending.length ? "outline" : "default"} onClick={() => draft.reset()} disabled={busy}>
          继续发版
        </Button>
        {canPromote && <Button disabled={busy} onClick={promote}><Icon name="upload" />上线提交</Button>}
        {!!sending.length && (
          <Button isLoading={busy} disabled={!!problem} onClick={review}>
            仅重试失败环境
          </Button>
        )}
      </div>
    </section>
  );
}
