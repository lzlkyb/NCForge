// 重命名符号（跨文件）。两步：先看会动哪些文件、各几处，再确认写入。
//
// 为什么不一输名字就改：改名是整个工程范围的写操作，NC 里一个 `getBillType` 能有上百处。
// 先给清单（文件名 + 处数），人才能判断「这次是不是真该全改」——比如有同名但不相干的方法时，
// 光看输入框是看不出来的。
import { useEffect, useState } from "react";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/button";
import { Icon } from "../ui/icon";
import { toast } from "../ui/toast";
import { baseName } from "../../lib/workspace";
import { applyRenamePlan, planRename, type RenamePlan } from "../../lib/renameSymbol";
import { cursorAt, wordAtCursor } from "../../lib/editorActions";
import { useDialogTaskPhase } from "../../hooks/useDialogTaskPhase";
import { WorkbenchEditPreview } from "./WorkbenchEditPreview";

interface Props {
  open: boolean;
  path: string | null;
  onClose: () => void;
}

export function RenameDialog({ open, path, onClose }: Props) {
  const [name, setName] = useState("");
  const [plan, setPlan] = useState<RenamePlan | null>(null);
  const { busy, writing, begin, current, finish, close } = useDialogTaskPhase(String(open) + ":" + path);
  const [error, setError] = useState<string | null>(null);

  // 每次打开都按当前光标重来：上一次的清单不能留（光标已经换了地方）
  useEffect(() => {
    if (!open) return;
    setName(wordAtCursor());
    setPlan(null);
    setError(null);
  }, [open, path]);

  const preview = async () => {
    const at = cursorAt();
    if (!path || !at) {
      setError("先把光标放到要改名的符号上（类名、方法名、字段名都可以）");
      return;
    }
    const ticket = begin("read"); if (ticket === null) return;
    setError(null);
    try {
      const next = await planRename(path, at.line, at.column, name);
      if (current(ticket)) setPlan(next);
    } catch (e) {
      if (current(ticket)) setError(String(e));
    } finally {
      finish(ticket);
    }
  };

  const apply = async () => {
    if (!plan) return;
    const ticket = begin("write"); if (ticket === null) return;
    try {
      const r = await applyRenamePlan(plan);
      // 分开报：写盘的那部分已经生效，编辑器里的还没保存，混成一句话会让人以为都完事了。
      // 只读标签跳过也要说——不说的话，工程停在「一半新名一半旧名」用户也不知道。
      const done =
        r.inEditor > 0
          ? `已重命名：${r.written} 个文件已写入，${r.inEditor} 个在编辑器里（改动未保存，记得 Ctrl+S）`
          : `已重命名：${r.written} 个文件已写入`;
      const skipped = r.skippedReadOnly.length;
      if (skipped > 0) {
        toast(
          `${done}；另有 ${skipped} 个只读标签（混合换行/编码有损）被跳过，这些文件里的引用没有改名`,
          r.written + r.inEditor === 0 ? "warning" : "success",
        );
      } else {
        toast(done, "success");
      }
      if (current(ticket)) onClose();
    } catch (e) {
      if (current(ticket)) setError("改名失败：" + e);
    } finally {
      finish(ticket);
    }
  };

  const total = plan?.groups.reduce((n, g) => n + g.edits.length, 0) ?? 0;

  return (
    // 只读查找可取消等待；真正写入期间保留窗口以核对结果。
    <Modal open={open} ariaLabel="重命名符号" onClose={() => close(onClose)} className="w-full max-w-lg rounded-[var(--r-card)] modal-surface p-5">
      <h4 className="mb-2 flex items-center gap-2 text-base font-semibold">
        <Icon name="edit" size={20} className="text-muted-foreground" />
        重命名符号
      </h4>
      <p className="mb-3 text-sm text-muted-foreground">
        预览这个符号的全部 Java 修改与文件移动；确认后一起写入，包含清单中文件的当前编辑内容。
      </p>

      <label className="mb-1 block text-xs text-muted-foreground" htmlFor="rename-input">
        新名字
      </label>
      <input
        id="rename-input"
        className="mb-3 w-full rounded-[var(--r-control)] border border-border bg-background px-2 py-1 text-sm"
        autoFocus
        value={name}
        disabled={busy}
        onChange={(e) => {
          setName(e.target.value);
          // 名字改了，上一份清单就作废——不然会拿旧清单去改新名字
          setPlan(null);
          setError(null);
        }}
        onKeyDown={(e) => {
          if (!e.nativeEvent.isComposing && e.key === "Enter" && !plan) {
            e.preventDefault();
            void preview();
          }
        }}
      />

      {busy && <p className="mb-2 text-xs text-muted-foreground" role="status">{writing ? "正在改名并写入文件，请等待写入回执；暂时不能关闭。" : "正在查找引用，可取消等待；取消后不会应用改名。"}</p>}
      {error && <p role="alert" className="mb-2 text-sm text-destructive-ink">{error}</p>}

      {plan && (
        <div className="mb-2 max-h-56 overflow-y-auto rounded-[var(--r-control)] border border-border">
          <div className="border-b border-border px-2 py-1 text-xs text-muted-foreground">
            {plan.groups.length} 个文件、{total} 处将被改动
          </div>
          {plan.groups.map((g) => (
            <div key={g.path} className="flex items-center gap-2 px-2 py-1 text-xs" title={g.path}>
              <span className="flex-1 truncate">{baseName(g.path)}</span>
              <span className="text-muted-foreground">{g.edits.length} 处</span>
            </div>
          ))}
          {plan.skipped.length > 0 && (
            <div className="border-t border-border px-2 py-1 text-xs text-muted-foreground">
              {plan.skipped.length} 个只读目标（jar 里的类）改不了，会跳过
            </div>
          )}
        </div>
      )}

      {plan?.workbench&&<WorkbenchEditPreview files={plan.workbench.files}/>}
      {plan?.workbench?.warnings.map((warning,i)=><p key={i} className="mt-2 text-xs text-warning-ink">{warning}</p>)}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="outline" size="sm" onClick={() => close(onClose)} disabled={writing}>
          {busy ? "取消等待" : "取消"}
        </Button>
        {plan ? (
          <Button size="sm" onClick={() => void apply()} disabled={busy}>
            {busy ? "写入中…" : `确认改名（${total} 处）`}
          </Button>
        ) : (
          <Button size="sm" onClick={() => void preview()} disabled={busy || !name.trim()}>
            {busy ? "查找中…" : "下一步：看会改哪些地方"}
          </Button>
        )}
      </div>
    </Modal>
  );
}
