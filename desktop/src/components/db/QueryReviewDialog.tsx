import { useRef, useState } from "react";
import { changeSchema, connOf, useConnRt, useDbConns } from "../../lib/dbStore";
import { ensureConnected } from "../../lib/dbConfirm";
import { dbSourceOf } from "../../lib/dbApi";
import { friendlyDbError } from "../../lib/db";
import { connectionKey } from "../../lib/dbResultContext";
import { queryReviewTarget, reviewFingerprint, reviewTargetLabel, type QueryReviewSource } from "../../lib/dbQueryReview";
import { queryParameters } from "../../lib/sqlQueryParameters";
import { Modal } from "../ui/Modal";
import { CodePreview } from "./CodePreview";
import "./sql-parameters.css";

export function QueryReviewDialog({ review, onClose }: { review: QueryReviewSource; onClose: () => void }) {
  const conns = useDbConns();
  const original = conns.find(conn => conn.id === review.connId);
  const originalKnown = !!original && review.fingerprint === reviewFingerprint(connectionKey(original), original.env);
  const [selection, setSelection] = useState(originalKnown ? "original" : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const useOriginal = selection === "original";
  const conn = useOriginal ? (originalKnown ? original : undefined) : conns.find(item => `conn:${item.id}` === selection);
  const rt = useConnRt(conn?.id);
  const connected = rt.status === "connected";
  const schema = rt.currentSchema ?? rt.info?.schema;
  const target = conn && connected ? queryReviewTarget(conn, schema) : null;
  const schemaChanged = useOriginal && connected && (schema ?? "") !== (review.schema ?? "");
  const params = queryParameters(review.sql);

  return <Modal open onClose={() => { if (!lock.current) onClose(); }} ariaLabel="复查查询" className="modal-surface dbx-parameter-dialog">
    <form onSubmit={async event => {
      event.preventDefault();
      if (!conn || lock.current) return;
      lock.current = true;
      setBusy(true);
      setError("");
      try {
        if (!target) {
          if (!(await ensureConnected(conn.id))) setError("连接未建立，请重试或选择其他连接。");
          return;
        }
        if (schemaChanged) {
          const live = connOf(conn.id);
          if (!live || review.fingerprint !== reviewFingerprint(connectionKey(live), live.env)) {
            setError("连接配置已变化，请重新选择复查目标。");
            return;
          }
          await changeSchema(conn.id, review.schema ?? "");
          return;
        }
        const { sql, parameterTypes, layout } = review;
        const { openQueryReview } = await import("../../lib/dbActions");
        if (await openQueryReview({ target, sql, parameterTypes, layout })) onClose();
      } catch (cause) {
        setError(friendlyDbError(cause));
      } finally {
        lock.current = false;
        setBusy(false);
      }
    }}>
      <h2>复查查询</h2>
      <p className="dbx-parameter-target"><span>查询来源</span><strong>{[review.source ?? original?.name ?? "未记录原连接", review.schema || "登录账号默认 schema"].join(" · ")}</strong></p>
      <label>复查目标
        <select autoFocus value={selection} disabled={busy} onChange={event => { setSelection(event.target.value); setError(""); }}>
          <option value="">选择连接与当前 schema</option>
          {originalKnown && <option value="original">原执行目标 · {original.name} · {review.schema || "登录账号默认 schema"}</option>}
          {conns.map(item => <option key={item.id} value={`conn:${item.id}`}>{dbSourceOf(item)} · 当前 schema</option>)}
        </select>
      </label>
      {target && <p className="dbx-parameter-target"><span>复查执行目标</span><strong>{reviewTargetLabel(target)}</strong></p>}
      {schemaChanged && <p className="dbx-parameter-error" role="alert">切回原 schema 会应用到该连接的全部会话。也可以选择使用当前 schema。</p>}
      {error && <p className="dbx-parameter-error" role="alert">{error}</p>}
      <CodePreview expandable={false} label="复查 SQL" text={review.sql} />
      <p className="dbx-muted">{params.length ? `打开草稿后可重新填写参数 ${params.map(name => ":" + name).join("、")}。` : "打开草稿后可核对 SQL，再手动执行。"}</p>
      <div className="dbx-parameter-footer">
        <button type="button" className="dbx-btn" disabled={busy} onClick={onClose}>取消</button>
        <button type="submit" className="dbx-btn pri" disabled={!conn || busy}>
          {schemaChanged ? "切回原 schema" : target ? "打开复查草稿" : "连接并核对 schema"}
        </button>
      </div>
    </form>
  </Modal>;
}
