import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "../ui/icon";

/** Apply the complete value to the local draft once; database writes still require review. */
export function GridTextEditor({ column, value, original, row, onApply, onClose, onChange }: {
  column: string; value: string; original?: string; row?: number;
  onApply: (value: string) => void; onClose: (initial: string) => void;
  onChange?: (value: string) => void;
}) {
  const [text, setText] = useState(value);
  const initial = useRef(value);
  const id = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  return <aside className="dbx-textedit" aria-label={"编辑 " + column} onPointerDown={e => e.stopPropagation()}
    onKeyDown={e => {
      e.stopPropagation();
      if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
      if (e.key === "Escape") { e.preventDefault(); onClose(initial.current); }
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); onApply(text); }
    }}>
    <header><strong>完整值编辑</strong><button type="button" className="dbx-btn ghost" aria-label="关闭完整值编辑" onClick={() => onClose(initial.current)}><Icon name="close" size={16} /></button></header>
    <div className="dbx-textedit-meta"><strong>{column}</strong><span>{row !== undefined && <>第 {row} 行 · </>}{text.length} 字符</span></div>
    <label className="dbx-textedit-label" htmlFor={id}>编辑值</label>
    <textarea ref={ref} id={id} className="dbx-textedit-area" value={text} spellCheck={false} onChange={e => { setText(e.target.value); onChange?.(e.target.value); }} />
    <details className="dbx-textedit-original"><summary>数据库原值</summary><pre>{(original ?? value) || "NULL"}</pre></details>
    <p className="dbx-textedit-note">应用后进入本地草稿，复核并写回后才会更新数据库。</p>
    <footer className="dbx-textedit-foot"><span>Ctrl+Enter 应用 · Esc 取消</span><button type="button" className="dbx-btn ghost" onClick={() => onClose(initial.current)}>取消</button><button type="button" className="dbx-btn pri" onClick={() => onApply(text)}>应用到草稿</button></footer>
  </aside>;
}
