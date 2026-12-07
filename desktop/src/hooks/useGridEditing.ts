import { useEffect, useRef, useState, type RefObject } from "react";
import { sameCell } from "../lib/db";
import type { Cell } from "../lib/dbApi";
import type { CellPos, GridEdit } from "../components/db/gridEdit";

/**
 * 网格的编辑态：进入编辑、提交（可带移动方向）、取消、以及「这一格回原值」。
 *
 * 从 `ResultGrid` 抽出来的原因有两个：那个组件已经贴着 300 行红线；而且这套
 * 语义在表页和 SQL 结果页要完全一致（Enter 下移、Tab 右移、Esc 取消），不能各写一份。
 *
 * `commit(move)` 里的 `move` 是 [行方向, 列方向]。到底之后夹在边界上不动，
 * 不做「自动新增一行」——那会让「按了 Enter 却多出一行」比停在原地更难解释。
 */
export function useGridEditing({ rows, order, visible, edit, onSel, reveal, boxRef }: {
  rows: Cell[][];
  order: number[];
  visible: number[];
  edit?: GridEdit;
  onSel: (pos: CellPos) => void;
  reveal: (col: number, rowIndex?: number) => void;
  boxRef: RefObject<HTMLDivElement | null>;
}) {
  const [editing, setEditing] = useState<{ pos: CellPos; value: string } | null>(null);
  /** Esc 退出编辑：`setEditing(null)` 卸掉 input 后的 blur 不能再提交一次。 */
  const cancelRef = useRef(false);
  const currentEdit = useRef(editing);
  const sourceRow = useRef<unknown>(null);
  const onPendingChange = edit?.onPendingChange;
  const targetCurrent = (pos: CellPos) => sourceRow.current === (edit?.rowIdentity?.(pos.r) ?? rows[pos.r]) && !!edit?.canEdit(pos.c, pos.r);
  const pending = !!editing && !sameCell(editing.value === "" ? null : editing.value,
    edit?.changed.has(editing.pos.r + ":" + editing.pos.c) ? edit.changed.get(editing.pos.r + ":" + editing.pos.c)! : rows[editing.pos.r]?.[editing.pos.c]);
  useEffect(() => { onPendingChange?.(pending); }, [pending, onPendingChange]);
  useEffect(() => () => onPendingChange?.(false), [onPendingChange]);

  const valueAt = (r: number, c: number): Cell =>
    edit?.changed.has(`${r}:${c}`) ? edit.changed.get(`${r}:${c}`)! : rows[r][c];

  const focusAt = (pos: CellPos) => {
    const index = order.indexOf(pos.r);
    if (index < 0) return;
    reveal(pos.c, index);
    requestAnimationFrame(() => {
      boxRef.current?.querySelector<HTMLElement>(`[id$="-${pos.r}-${pos.c}"]`)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      boxRef.current?.focus({ preventScroll: true });
    });
  };

  /** 进入编辑；这一格不可编辑时返回 false，调用方据此改走「打开详情」。
   *
   *  `seed` 用于两种「先给个值」的入口：活动格替换输入
   *  与大文本编辑（Shift+Enter 打开编辑框时带上原值）。 */
  const startEdit = (pos: CellPos, seed?: string): boolean => {
    if (!edit?.canEdit(pos.c, pos.r)) return false;
    const v = seed ?? valueAt(pos.r, pos.c);
    sourceRow.current = edit.rowIdentity?.(pos.r) ?? rows[pos.r];
    currentEdit.current = { pos, value: v === null || v === undefined ? "" : String(v) };
    setEditing(currentEdit.current);
    return true;
  };

  const commit = (move?: [number, number], value?: string, focus = true) => {
    if (cancelRef.current) { cancelRef.current = false; return false; }
    const current = currentEdit.current;
    if (!current) return true;
    const { r, c } = current.pos;
    // Draft arrays are rebuilt when another draft is added; only the target's identity matters.
    // Keep rejected input visible and let review abort rather than silently writing an old plan.
    if (!targetCurrent(current.pos)) return false;
    currentEdit.current = null;
    setEditing(null);
    edit?.onPendingChange?.(false);
    // Oracle 里空串就是 NULL，直接记成 NULL，预览 SQL 才不会误导
    const text = value ?? current.value;
    const v: Cell = text === "" ? null : text;
    if (!sameCell(v, rows[r][c]) || edit?.changed.has(`${r}:${c}`)) edit?.onEdit(r, c, v);
    const next = move ? step(order, visible, current.pos, move[0], move[1]) : null;
    if (next) { onSel(next); focusAt(next); } else if (focus) boxRef.current?.focus();
    return true;
  };

  // Esc 置位后要有人复位：正常路径是 input 卸载时的 blur 走到 `commit` 消费掉；
  // 若那一次 blur 没触发，下一次 Enter 就会被这里吞掉。微任务兜底复位，不影响同一 tick 的 blur。
  const cancel = () => { cancelRef.current = true; currentEdit.current = null; setEditing(null); boxRef.current?.focus(); queueMicrotask(() => { cancelRef.current = false; }); };
  const setValue = (value: string) => {
    const current = currentEdit.current;
    currentEdit.current = current ? { ...current, value } : null;
    setEditing(currentEdit.current);
  };
  const restoreValue = (value: string) => {
    if (currentEdit.current && targetCurrent(currentEdit.current.pos)) { setValue(value); return true; }
    cancel(); return false;
  };
  // Review must include an input that has not blurred yet, including the full-value textarea.
  useEffect(() => {
    const box = boxRef.current;
    const flush = (event: Event) => {
      if (!commit(undefined, box?.parentElement?.querySelector<HTMLTextAreaElement>(".dbx-textedit-area")?.value)) event.preventDefault();
    };
    box?.addEventListener("ncforge-grid-flush", flush);
    return () => box?.removeEventListener("ncforge-grid-flush", flush);
  });
  const tab = (backwards: boolean) => {
    const current = currentEdit.current;
    if (!current) return;
    const next = step(order, visible, current.pos, 0, backwards ? -1 : 1);
    if (next) { commit([0, backwards ? -1 : 1]); return; }
    commit(undefined, undefined, false);
    const box = boxRef.current;
    if (!box) return;
    const candidates = [...document.querySelectorAll<HTMLElement>('button:not(:disabled),a[href],input:not(:disabled),textarea:not(:disabled),select:not(:disabled),[tabindex="0"]')]
      .filter(el => !box.contains(el) && !el.closest('[hidden],[inert]') && el.getClientRects().length > 0);
    const adjacent = backwards ? candidates.filter(el => !!(box.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING)).slice(-1)[0]
      : candidates.find(el => !!(box.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING));
    adjacent?.focus();
  };

  return { editing, valueAt, startEdit, setValue, restoreValue, commit, cancel, tab };
}

/** 按显示顺序走一步；出界就夹在边上，不动时返回 null（调用方只需聚焦当前格）。 */
export function step(order: number[], visible: number[], pos: CellPos, dr: number, dc: number): CellPos | null {
  const ri = order.indexOf(pos.r), ci = visible.indexOf(pos.c);
  if (ri < 0 || ci < 0) return null;
  const r = order[Math.max(0, Math.min(order.length - 1, ri + dr))];
  const c = visible[Math.max(0, Math.min(visible.length - 1, ci + dc))];
  return r === pos.r && c === pos.c ? null : { r, c };
}
