import { useEffect, useRef, useState } from "react";
import { renameSqlTab, type DbTabItem } from "../lib/dbStore";

/**
 * SQL 页签行内重命名的状态机：开始、提交、取消与焦点归还。
 *
 * 提交分两种：Enter 提交后回到本标签；点到别处触发的失焦提交不抢回焦点，
 * 否则用户点另一个标签会被拉回来。Escape 卸载输入框产生的 blur 由 `cancelled` 挡住。
 */
export function useDbTabRename(focusTab: (id: string) => void) {
  const [editing, setEditing] = useState<{ id: string; draft: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelled = useRef(false);
  const editingId = editing?.id;

  useEffect(() => {
    if (!editingId) return;
    cancelled.current = false;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [editingId]);

  const begin = (tab: DbTabItem) => {
    if (tab.kind !== "sql") return;
    setEditing({ id: tab.id, draft: tab.title });
  };

  const commit = (refocus = true) => {
    if (cancelled.current) { cancelled.current = false; return; }
    if (!editing) return;
    renameSqlTab(editing.id, editing.draft);
    setEditing(null);
    if (refocus) focusTab(editing.id);
  };

  const setDraft = (draft: string) => setEditing((cur) => (cur ? { ...cur, draft } : cur));

  const cancel = () => {
    if (!editing) return;
    cancelled.current = true;
    setEditing(null);
    focusTab(editing.id);
  };

  return { editing, inputRef, begin, setDraft, commit, cancel };
}