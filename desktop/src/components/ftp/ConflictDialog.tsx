import { useState } from "react";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/button";
import { SettingsRow } from "../ui/SettingsRow";
import { SettingsChoice } from "../ui/SettingsChoice";
import { formatSize, formatTime, type Conflict } from "../../lib/ftp";

type Choice = "skip" | "overwrite";

/** 目标位置已有同名文件（设置为「询问」时）：逐个选跳过或覆盖，默认全部跳过。确认时交出要覆盖的项。 */
export function ConflictDialog({ conflicts, target, onCancel, onConfirm }: {
  conflicts: Conflict[];
  /** 如「上传到生产A /patch/2026」。 */
  target: string;
  onCancel: () => void;
  onConfirm: (overwrite: string[]) => void;
}) {
  const all = (c: Choice) => Object.fromEntries(conflicts.map((x) => [x.rel, c])) as Record<string, Choice>;
  const [choices, setChoices] = useState(() => all("skip"));
  return <Modal open closeOnOverlay={false} onClose={onCancel} ariaLabel="目标位置已有同名文件" className="modal-surface rounded-2xl">
    <div className="flex max-h-[80vh] w-[var(--w-modal-md)] max-w-[calc(100vw-32px)] break-all flex-col gap-3 p-5">
      <h2 className="text-base font-medium">目标位置已有同名文件</h2>
      <p className="text-sm text-muted-foreground">{target}；默认跳过。不想每次都问，可在设置 · 正式上线环境里改成一律覆盖或跳过。</p>
      <div className="overflow-y-auto">
        {conflicts.map((c, i) => <SettingsRow key={c.rel} last={i === conflicts.length - 1}
          label={<span className="font-mono text-xs">{c.rel}</span>}
          sub={`已有 ${formatSize(c.existingSize)}${c.existingModified ? ` · ${formatTime(c.existingModified)}` : ""}，本次 ${formatSize(c.size)}`}
          control={<SettingsChoice label="处理方式" value={choices[c.rel]}
            options={[{ value: "skip", label: "跳过" }, { value: "overwrite", label: "覆盖" }]}
            onChange={(v) => setChoices({ ...choices, [c.rel]: v as Choice })} />} />)}
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={() => setChoices(all("skip"))}>全部跳过</Button>
        <Button variant="ghost" onClick={() => setChoices(all("overwrite"))}>全部覆盖</Button>
        <Button variant="outline" onClick={onCancel}>取消</Button>
        <Button onClick={() => onConfirm(conflicts.filter((c) => choices[c.rel] === "overwrite").map((c) => c.rel))}>按选择继续</Button>
      </div>
    </div>
  </Modal>;
}
