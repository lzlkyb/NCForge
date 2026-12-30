import { useState } from "react";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { InlineNotice } from "../ui/notice";
import { releaseErrorText } from "../../lib/release";

/** 新建文件夹 / 重命名：输入一个名字，提交失败就把原因留在弹窗里，改了再试。 */
export function NameDialog({ title, label, initial, onCancel, onSubmit }: {
  title: string;
  label: string;
  initial: string;
  onCancel: () => void;
  onSubmit: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSubmit(name.trim());
    } catch (e) {
      setError(releaseErrorText(e));
      setBusy(false);
    }
  };
  return <Modal open closeOnOverlay={false} onClose={busy ? () => {} : onCancel} ariaLabel={title} className="modal-surface rounded-2xl">
    <form className="flex w-[var(--w-modal-sm)] flex-col gap-3 p-5" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <h2 className="text-base font-medium">{title}</h2>
      <label className="flex flex-col gap-1 text-sm">{label}
        <Input autoFocus value={name} spellCheck={false} disabled={busy} onChange={(e) => setName(e.target.value)}
          onFocus={(e) => { const dot = e.target.value.lastIndexOf("."); e.target.setSelectionRange(0, dot > 0 ? dot : e.target.value.length); }} />
      </label>
      {error && <InlineNotice variant="error">{error}</InlineNotice>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>取消</Button>
        <Button type="submit" isLoading={busy} disabled={!name.trim() || name.trim() === initial}>确定</Button>
      </div>
    </form>
  </Modal>;
}
