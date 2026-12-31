import { useRef, useState, type Ref } from "react";
import { Icon } from "../ui/icon";
import { patchPathIsAbsolute } from "../../lib/patchValidation";

export function PatchDescription({ value, onChange, error, inputRef }: {
  value: string; onChange: (value: string) => void; error?: string; inputRef: Ref<HTMLInputElement>;
}) {
  return <div className="pk-desc-field">
    <label className="pk-desc"><span>改动描述<small aria-hidden="true">必填</small></span>
      <input required ref={inputRef} value={value} placeholder="如：库存借出借入跨组织改造" spellCheck={false}
        aria-invalid={!!error || undefined} aria-describedby={error ? "patch-desc-error" : undefined}
        onChange={e => onChange(e.target.value)}/>
    </label>
    {error && <p className="pk-field-error" id="patch-desc-error" role="alert">{error}</p>}
  </div>;
}

/** 挂 SQL 只收路径；输入错误留在输入框旁，不占用全局错误通知。 */
export function SqlAdder({ onAdd }: { onAdd: (path: string) => void }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const close = () => { setOpen(false); setError(null); };
  if (!open) return <button type="button" className="pk-link" onClick={() => setOpen(true)}><Icon name="plus" size={16}/>挂 SQL</button>;
  const commit = () => {
    const path = value.trim();
    if (!path || !patchPathIsAbsolute(path)) { setError("请输入 SQL 文件的绝对路径，例如 D:\\nc\\ddl.sql"); inputRef.current?.focus(); return; }
    onAdd(path); setValue(""); close();
  };
  return <span className="pk-sql-field"><span className="pk-sql-add">
    <input ref={inputRef} autoFocus aria-label="附带的 SQL 文件路径" value={value} placeholder="D:\\nc\\ddl.sql" spellCheck={false}
      aria-invalid={!!error || undefined} aria-describedby={error ? "patch-sql-error" : undefined}
      onChange={e => { setValue(e.target.value); setError(null); }}
      onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) commit(); if (e.key === "Escape") close(); }}/>
    <button type="button" className="pk-link" onClick={commit}>确定</button>
    <button type="button" className="pk-link" onClick={close}>取消</button>
  </span>{error && <span className="pk-field-error" id="patch-sql-error" role="alert">{error}</span>}</span>;
}
