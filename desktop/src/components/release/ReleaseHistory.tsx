import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useReleaseRecords, RELEASE_RECENT_KEY } from "../../hooks/useReleaseRecent";
import { releaseErrorText, statusTone, type ReleaseEnv } from "../../lib/release";
import { Button } from "../ui/button";
import { Icon } from "../ui/icon";

function Status({ text }: { text: string }) {
  return (
    <span className="rw-status" data-tone={text === "执行中" ? "running" : statusTone(text)}>
      <i />
      {text || "暂无状态"}
    </span>
  );
}
export interface RecordFilter {
  env?: string;
  open?: string;
  submitted?: boolean;
}
export function ReleaseHistory({
  envs,
  initial,
  view,
}: {
  envs: ReleaseEnv[];
  initial?: RecordFilter;
  view?: (filter: RecordFilter) => void;
}) {
  const client = useQueryClient();
  const recent = useReleaseRecords(envs);
  const [env, setEnv] = useState(initial?.env ?? "");
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(initial?.open ?? "");
  const loading = recent.some((q) => q.isFetching);
  const mini = !!view;
  const bills = envs
    .flatMap((e, i) =>
      e.hasSecret ? (recent[i].data ?? []).map((b) => ({ ...b, env: e, key: JSON.stringify([e.id, b.vbillcode]) })) : [],
    )
    .sort((a, b) => b.time.localeCompare(a.time));
  const selected = envs.some((e) => e.id === env) ? env : "";
  const keyword = query.trim().toLowerCase();
  const list = mini
    ? bills.slice(0, 3)
    : bills.filter(
        (b) =>
          (!selected || b.env.id === selected) &&
          (!status || status === b.status) &&
          [b.memo, b.vbillcode, ...b.rows.flatMap(r => [r.questionid, r.files])].join(" ").toLowerCase().includes(keyword),
      );
  return (
    <section className={mini ? "rw-recent" : "rw-history"}>
      {view ? (
        <div className="rw-line">
          <h3>最近发版</h3>
          <button className="rw-link" onClick={() => view({})}>
            查看全部
            <Icon name="chevronRight" />
          </button>
        </div>
      ) : (
        <div className="rw-line rw-filter">
          <select value={selected} aria-label="筛选环境" onChange={(e) => setEnv(e.target.value)}>
            <option value="">全部环境</option>
            {envs.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </select>
          <select value={status} aria-label="筛选状态" onChange={(e) => setStatus(e.target.value)}>
            <option value="">全部状态</option>
            {[...new Set([...bills.map((b) => b.status), status])].filter(Boolean).map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          <label>
            <Icon name="search" />
            <input type="search" placeholder="搜索说明、单号或补丁包" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          <Button
            variant="ghost"
            onClick={() => void client.refetchQueries({ queryKey: RELEASE_RECENT_KEY, type: "active" })}
            disabled={loading}
          >
            <Icon className={loading ? "animate-spin" : ""} name="refresh" />
            刷新
          </Button>
        </div>
      )}
      {envs.map((e, i) => {
        const error = recent[i].error;
        if (selected && e.id !== selected) return null;
        if (!e.hasSecret)
          return (
            <p className="rl-hint" key={e.id}>
              {e.name} 尚未设置个人密钥
            </p>
          );
        return error ? (
          <p role="alert" className="rw-error" key={e.id}>
            {e.name} 查询失败，{releaseErrorText(error)}
          </p>
        ) : null;
      })}
      <div className="rw-list">
        {!mini && (
          <div className="rw-row head">
            <span>发版说明</span>
            <span>部署环境</span>
            <span>状态</span>
            <span>提交时间</span>
          </div>
        )}
        {list.map((b) => {
          const open = expanded === b.key;
          return (
            <div key={b.key}>
              <button
                className="rw-row"
                aria-expanded={open}
                onClick={() => (view ? view({ open: b.key }) : setExpanded(open ? "" : b.key))}
              >
                <span className="rw-clip" title={b.memo}>
                  {b.memo || b.rows[0]?.files || b.vbillcode}
                </span>
                <span className="rw-clip" title={b.env.name}>
                  {b.env.name}
                </span>
                <Status text={b.status} />
                <time title={b.time}>{b.time.replace(/^\d{4}-/, "")}</time>
                <Icon name={open ? "chevronDown" : "chevronRight"} />
              </button>
              {open && (
                <section className="rw-details">
                  <div className="rw-line">
                    <b>{b.memo}</b>
                    <code>{b.vbillcode}</code>
                  </div>
                  {!b.rows.length && <small>这张单子没有补丁行</small>}
                  {b.rows.map((r, i) => (
                    <div key={i} className="rw-detail">
                      <Icon name="package" />
                      <span>{r.files}</span>
                      <small>问题单号 {r.questionid || "—"}</small>
                      <small>测试人 {r.tester || "—"}</small>
                      <Status text={r.state} />
                      {r.failreason && <p className="rw-error">{r.failreason}</p>}
                    </div>
                  ))}
                </section>
              )}
            </div>
          );
        })}
        {!list.length && (
          <div className="rw-none">
            {loading ? "正在查询…" : query || env || status ? "暂无符合条件的发版记录" : "暂无发版记录"}
          </div>
        )}
      </div>
    </section>
  );
}
