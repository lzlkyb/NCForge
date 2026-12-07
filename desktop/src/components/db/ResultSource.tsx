import { CodePreview } from "./CodePreview";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../ui/icon";
import { isImeComposing } from "../../lib/utils";
import type { ResultSnapshot } from "../../lib/dbResultTools";
import type { QueryReviewSource } from "../../lib/dbQueryReview";
import { canReviewQuery } from "../../lib/sqlQueryParameters";
import { QueryReviewDialog } from "./QueryReviewDialog";
import { SaveQueryTemplate } from "./SqlParameterDialog";
import { useViewActive } from "../../lib/viewActivity";

/** Render outside the result's scroll container so a short result pane cannot clip its provenance. */
export function ResultSource({ snapshot, meta, review }: { snapshot: ResultSnapshot; meta: ReactNode; review?: QueryReviewSource }) {
  const [open, setOpen] = useState(false);
  const active = useViewActive();
  // 键盘切换文档不会触发外部指针事件，来源浮层也必须跟随所属结果隐藏。
  useEffect(() => { if (!active) setOpen(false); }, [active]);
  const [action, setAction] = useState<{ kind: "review" | "template"; source: QueryReviewSource } | null>(null);
  const sql = review?.sql;
  const reviewable = useMemo(() => sql !== undefined && canReviewQuery(sql), [sql]);
  const [position, setPosition] = useState({ left: 12, top: 12 });
  const anchor = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null);
  const close = () => { setOpen(false); anchor.current?.focus({ preventScroll: true }); };
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const a = anchor.current?.getBoundingClientRect(), p = panel.current;
      if (!a || !p) return;
      setPosition({ left: Math.max(12, Math.min(a.right - p.offsetWidth, window.innerWidth - p.offsetWidth - 12)),
        top: Math.max(12, Math.min(a.bottom + 6, window.innerHeight - p.offsetHeight - 12)) });
    };
    place(); panel.current?.querySelector("pre")?.focus({ preventScroll: true });
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!panel.current?.contains(event.target as Node) && !anchor.current?.contains(event.target as Node)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || isImeComposing(event)) return;
      event.preventDefault(); event.stopPropagation(); setOpen(false); anchor.current?.focus({ preventScroll: true });
    };
    const scroll = (event: Event) => { if (!panel.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside, true); window.addEventListener("keydown", key, true);
    window.addEventListener("scroll", scroll, true);
    return () => { document.removeEventListener("pointerdown", outside, true); window.removeEventListener("keydown", key, true); window.removeEventListener("scroll", scroll, true); };
  }, [open]);
  return <>
    <button ref={anchor} type="button" className="dbx-ibtn" title="查看结果来源 · SQL、连接与 schema" aria-label="查看查询来源" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(v => !v)}>
      <Icon name="querySource" size={16} />
    </button>
    {open && createPortal(<div ref={panel} className="dbx-source-popover" style={position} role="dialog" aria-modal="false" aria-label="查询来源">
      <header><strong>查询来源</strong><button type="button" className="dbx-ibtn" aria-label="关闭查询来源" onClick={close}><Icon name="close" size={16} /></button></header>
      <div className="dbx-source-meta"><span>{snapshot.source}</span><time>{new Date(snapshot.at).toLocaleString()}</time></div>
      {snapshot.schema !== undefined && <div className="dbx-source-meta">执行 schema：{snapshot.schema || "登录账号"}</div>}
      <div className="dbx-source-meta"><span>{snapshot.complete ? "完整查询结果" : "已读取部分数据"}</span>{meta}</div>
      <CodePreview expandable={false} label="已执行的 SQL" text={snapshot.sql}/>
      {review && reviewable && <div className="dbx-parameter-footer">
        {review.connId && <button type="button" className="dbx-btn" onClick={() => { close(); setAction({ kind: "template", source: review }); }}>保存为模板</button>}
        <button type="button" className="dbx-btn pri" onClick={() => { close(); setAction({ kind: "review", source: review }); }}>复查</button>
      </div>}
    </div>, document.body)}
    {action?.kind === "review" && <QueryReviewDialog review={action.source} onClose={() => setAction(null)} />}
    {action?.kind === "template" && action.source.connId &&
      <SaveQueryTemplate {...action.source} connId={action.source.connId} onClose={() => setAction(null)} />}
  </>;
}
