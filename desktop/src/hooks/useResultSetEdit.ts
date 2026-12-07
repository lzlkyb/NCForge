import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "../components/ui/toast";
import { friendlyDbError } from "../lib/db";
import { cloneDraftValues } from "../lib/cloneDraftRow";
import { canEditCell, blockedCellReason, writeCellWithTwins, type CellRuleContext } from "../lib/resultEditRules";
import { dbApi, type Cell, type ColumnMeta } from "../lib/dbApi";
import { rowsWithDrafts } from "../lib/tableRows";
import { patchTab, setTx, setTxNotice, type SqlTab } from "../lib/dbStore";
import { beginOperation } from "../lib/operations";
import type { ResultExecutionContext } from "../lib/dbResultContext";
import { confirmWriteTarget, currentWriteTargetIssue } from "../lib/dbWriteTarget";
import { dbTaskSpec, dbTxKey } from "../lib/dbOperations";
import { useResultSetBaseline } from "./useResultSetBaseline";
import { useResultSetDrafts } from "./useResultSetDrafts";
import { useResultSetPlan } from "./useResultSetPlan";
import { txEpochOf, useTxEpoch } from "../lib/dbTxEpoch";
import { useResultSetEditModel } from "./useResultSetEditModel";
import { binaryRowSql } from "../lib/tableLob";
import type { GridEdit } from "../components/db/gridEdit";
/**
 * SQL 控制台结果页的「直接改数据」。
 *
 * 与表页共用同一套写回口径（`optimisticChanges` + 原值守卫 + 生产库确认），
 * 差别只在定位方式：表页知道自己查的是哪张表，而这里要先从 SQL 判断。
 * 判断不成立时**照样把原因返回给界面**——用户需要知道为什么双击没反应。
 *
 * 行级增删与表页同一套虚拟行号口径：`rows.length + i` 是第 i 条新增草稿行，
 * `deleted` 里放真实行号（只标记，写回时才真的删）。写回成功的值就地覆盖
 * 显示行（`applied`），不回写 store——结果集是执行时的一次快照，
 * 改了就与「再执行一次会看到什么」分叉。
 */
export function useResultSetEdit({ tabId, connId, slot, sql, columns, rows, schema, context }: {
  tabId: string;
  connId: string | null;
  slot?: string | null;
  sql: string;
  columns: ColumnMeta[];
  rows: Cell[][];
  /** 执行这条 SQL 时的默认 schema；写回与表结构读取都用它限定，之后切 schema 也不会串表。 */
  schema?: string;
  context?: ResultExecutionContext;
}) {
  const model = useResultSetEditModel({ connId, sql, schema, columns });
  const { tableRef, rowidCol, sourceName, twinsOf, keyInfo, usable, blocked } = model;
  const [changed, setChanged] = useState<Map<string, Cell>>(new Map());
  /** 写回成功后更新的值：`行:列` → 新值。基准是数据库快照，不是屏幕上被草稿行改过的行。 */
  const [applied, setApplied] = useState<Map<string, Cell>>(new Map());
  const [removed, setRemoved] = useState<Set<number>>(new Set());
  // 回滚把已经写进库的值撤掉了：本地那份「写回后的值」不能再当基准，
  // 否则后续原值校验拿一个库里不存在的值去比，永远 0 行命中。
  const txEpoch = useTxEpoch(connId, slot);
  const seenTxEpoch = useRef(txEpoch.seq);
  useEffect(() => {
    if (txEpoch.seq === seenTxEpoch.current) return;
    seenTxEpoch.current = txEpoch.seq;
    if (txEpoch.action === "rollback") setApplied(new Map());
  }, [txEpoch.seq, txEpoch.action]);
  const [saving, setSaving] = useState(false);
  const [writeError, setWriteError] = useState("");
  /** 每格编辑代数：旧保存快照只能清理它自己见过的值，不能误删之后的新编辑。 */
  const editVersions = useRef(new Map<string, number>());
  const bumpVersion = (row: number, col: number) => {
    const key = `${row}:${col}`;
    editVersions.current.set(key, (editVersions.current.get(key) ?? 0) + 1);
  };
  const { drafts, addRow, undoChange } = useResultSetDrafts(rows, columns.length, setChanged);
  // `reset` 是稳定引用（useCallback），可以直接进依赖；`drafts` 对象本身每次渲染新建，不行。
  const resetDrafts = drafts.reset;
  // 「加载更多」是纯追加：旧行下标不变，上一批改动与草稿仍然对应原来的行。
  // 只有换了一条 SQL / 重新执行 / 换了结果集（前缀不一致）才清空。
  // 这里不能只看 `rows` 引用：续取成功后 store 总会生成新数组。
  const previous = useRef<{ sql: string; rows: Cell[][] } | null>(null);
  useEffect(() => {
    const prev = previous.current;
    previous.current = { sql, rows };
    const appended = !!prev && prev.sql === sql && rows.length >= prev.rows.length
      && prev.rows.every((row, i) => rows[i] === row);
    if (appended) return;
    setChanged(new Map());
    setApplied(new Map());
    setRemoved(new Set());
    resetDrafts();
  }, [sql, rows, resetDrafts]);
  const baseline = useResultSetBaseline(rows, applied);
  /** 显示行 = 上面那份 + 新增草稿行。 */
  const displayRows = useMemo(() => rowsWithDrafts(baseline, drafts.drafts, columns.length), [baseline, drafts.drafts, columns.length]);
  const rowHistoryScope = useMemo(() => ({ scope: drafts.history.scope, baseline, removed }), [drafts.history.scope, baseline, removed]);
  const edit = useMemo<GridEdit | undefined>(() => {
    if (!usable) return undefined;
    const update = (fn: (next: Map<string, Cell>) => void) =>
      setChanged(current => { const next = new Map(current); fn(next); return next; });
    const keyCols = keyInfo.keyCols;
    // 定位列在结果里可能出现多次（`select t.id, t.*`）：既然值相同，几格都锁住，
    // 否则改掉其中一格会让 WHERE 定位到「改之前」的那一行。
    const locked = new Set(keyInfo.lockedCols ?? keyCols);
    const base = baseline.length;
    const rules: CellRuleContext = { columns, baseline, base, locked, rowidCol, sourceName, twinsOf };
    const writeCell = (next: Map<string, Cell>, row: number, col: number, value: Cell) =>
      writeCellWithTwins(rules, next, row, col, value);
    return {
      canEdit: (col, row) => !saving && canEditCell(rules, col, row),
      blockedReason: (col, row) => blockedCellReason(rules, col, row),
      changed,
      rowHistory: { ...drafts.history, scope: rowHistoryScope, enabled: !saving },
      onAddRow: () => { if (!saving) addRow(); },
      relatedColumns: twinsOf,
      onEdit: (row, col, value) => {
        if (saving) return;
        // 虚拟行号：填的是草稿，不进 `changed`（写回时按 INSERT 生成）。
        if (row >= base) {
          for (const c of [col, ...twinsOf(col)]) drafts.setCell(row, c, value);
          return;
        }
        for (const c of [col, ...twinsOf(col)]) bumpVersion(row, c);
        update(next => writeCell(next, row, col, value));
      },
      onResetCell: (row, col) => {
        if (saving) return;
        if (row >= base) {
          for (const c of [col, ...twinsOf(col)]) drafts.setCell(row, c, null);
          return;
        }
        update(next => {
          for (const c of [col, ...twinsOf(col)]) { bumpVersion(row, c); next.delete(`${row}:${c}`); }
        });
      },
      onEditMany: (cells) => {
        if (saving) return;
        // 整批一次 setState：以前在循环里逐格调 `update`，而 `update` 每次 `new Map(current)`
        // 全量复制——粘 5000 格就是 5000 份 Map，界面直接卡住几秒。
        const draftCells = cells.filter(cell => cell.row >= base);
        for (const { row, col, value } of draftCells) {
          for (const c of [col, ...twinsOf(col)]) drafts.setCell(row, c, value);
        }
        const real = cells.filter(cell => cell.row < base);
        if (!real.length) return;
        update(next => {
          for (const { row, col, value } of real) {
            for (const c of [col, ...twinsOf(col)]) bumpVersion(row, c);
            writeCell(next, row, col, value);
          }
        });
      },
      // Copy displayed drafts, excluding locators and incomplete LOB previews.
      onCloneRow: (row) => {
        if (saving) return;
        const locator = new Set([...locked, ...(rowidCol >= 0 ? [rowidCol] : [])]);
        const values = (displayRows[row] ?? []).map((original, c) => changed.has(`${row}:${c}`) ? changed.get(`${row}:${c}`)! : original);
        drafts.add(cloneDraftValues(values, locator, columns));
      },
      rowState: (row) => drafts.status(row) ?? (removed.has(row) ? "removed" : undefined),
      isDraftRow: (row) => row >= base,
      rowIdentity: row => row >= base ? drafts.drafts[row - base]?.id : baseline[row],
      onDeleteRow: (row) => { if (!saving) drafts.removeRow(row); },
      onRestoreRow: (row) => { if (!saving) drafts.restoreRow(row); },
    };
  }, [usable, columns, baseline, displayRows, keyInfo.keyCols, keyInfo.lockedCols, rowidCol, sourceName, twinsOf, changed, drafts, removed, saving, rowHistoryScope, addRow]);

  // 计划在 render 期算，但异常不会穿到 React：出错时保留原因交给工具条显示，
  // 别像以前那样静默变成「0 条」把按钮藏掉。
  const planned = useResultSetPlan({
    tableRef, columns, baseline, keyCols: keyInfo.keyCols, rowidCol, sourceName, changed,
    deleted: drafts.deleted, rows, drafts: drafts.drafts,
  });
  const changes = planned.changes;
  const count = changes.length;
  const planError = planned.error;
  /** 有任何未写回改动（含还没填值的新增草稿行）：换页 / 关标签前要问一句。 */
  const dirty = changed.size > 0 || drafts.pending > 0;
  const save = useCallback(() => {
    if (!connId || !usable) return;
    setWriteError("");
    const targetIssue = () => currentWriteTargetIssue(connId, context, { tabId, slot });
    const issue = targetIssue();
    if (issue) { setWriteError(issue); return; }
    if (planned.error) { setWriteError(planned.error); return; }
    if (!changes.length) return;
    const saveVersions = new Map(editVersions.current);
    const task = beginOperation(
      dbTaskSpec(dbTxKey(connId, slot), "写回结果集", connId, slot ?? "主会话", undefined, tabId),
    );
    if (!task) return;
    void (async () => {
      if (!(await confirmWriteTarget(task, targetIssue, tabId, connId, changes, schema))) return;
      setSaving(true);
      setTxNotice(connId, slot ?? null, tabId, undefined);
      let done = 0;
      let auto = false;
      const epoch = txEpochOf(connId, slot);
      const interruptForTxChange = () => {
        const text = "写回期间会话事务已提交或回滚，已停止后续写入；本次结果请重新读取核对。";
        setTxNotice(connId, slot ?? null, tabId, { kind: "lost", text, verify: true });
        task.finish("failed", "写回中断：事务状态变化，结果待核对");
      };
      const writeProgress = () => done === 0 ? "" : auto
        ? ` 前 ${done} 行已自动提交。`
        : ` 前 ${done} 行已写入当前会话，请核对事务状态。`;
      try {
        for (const change of changes) {
          if (txEpochOf(connId, slot).seq !== epoch.seq) { interruptForTxChange(); return; }
          const changedTarget = targetIssue();
          if (changedTarget) throw new Error(changedTarget);
          task.update({ phase: `写回第 ${done + 1} / ${changes.length} 条`, progress: { done, total: changes.length } });
          const r = await dbApi.execBound(connId, change.sql, change.params, 1, 60, slot ?? null);
          if (txEpochOf(connId, slot).seq !== epoch.seq) { interruptForTxChange(); return; }
          if (r.tx) {
            auto = r.tx.autoCommit;
            if (slot) patchTab<SqlTab>(tabId, { tx: r.tx });
            else setTx(connId, r.tx);
          }
          if (r.kind !== "update" || r.updateCount !== 1) {
            // 三种没命中要说不同的话：INSERT 失败多半是必填列没填 / 唯一键冲突，
            // DELETE 没命中是「别人先删了」，UPDATE 没命中是原值被改过。
            const reason = change.kind === "insert"
              ? "新增行写回失败：可能必填列没填或唯一键冲突，已停止写回。"
              : change.kind === "delete"
                ? `第 ${change.row + 1} 行在写回前已被其他人删除，删除没有命中，已停止写回。`
                : `第 ${done + 1} 条没命中记录：原值已被别人改过或记录已删除。已停止写回。`;
            setWriteError(reason + writeProgress());
            break;
          }
          done += 1;
          if (change.kind === "update") {
            setApplied(current => {
              const next = new Map(current);
              for (const x of change.cells) next.set(`${change.row}:${x.column}`, x.after);
              return next;
            });
            setChanged(current => {
              const next = new Map(current);
              for (const x of change.cells) {
                const key = `${change.row}:${x.column}`;
                if (saveVersions.get(key) === editVersions.current.get(key)) next.delete(key);
              }
              return next;
            });
          } else if (change.kind === "insert") {
            // 新增成功后撤掉草稿行。新增是倒序执行的，撤一行不影响还没写回的那几条行号。
            drafts.restoreRow(change.row);
          } else {
            // 删除成功：库里已经没了，但结果是执行时的快照、这一行还在。
            // 撤掉「待删除」标记（否则脏计数不清、再点写回会重复 DELETE），
            // 同时记成「已写回删除」——视觉上明确是删掉的，不会让人以为没生效。
            setRemoved(current => (current.has(change.row) ? current : new Set(current).add(change.row)));
            drafts.restoreRow(change.row);
          }
        }
        if (done === changes.length) {
          task.finish("success", `已写回 ${done} 行${auto ? "（自动提交）" : "，尚未提交"}`);
          if (auto) toast(`已提交 ${done} 行`, "success");
        } else {
          task.finish("failed", `写回中断：成功 ${done} / 共 ${changes.length} 条`);
        }
      } catch (e) {
        task.finish("failed", `写回失败；前 ${done} 行${auto ? "已自动提交" : "仍在未提交事务中"}`);
        setWriteError(friendlyDbError(e) + writeProgress());
      } finally {
        setSaving(false);
      }
    })();
  }, [connId, usable, planned.error, changes, tabId, slot, drafts, schema, context]);

  return {
    edit,
    blocked,
    /** 原因与下一步显示在网格内，可关闭后重新查看。 */
    blockedHint: blocked ? `${blocked}。${model.diagnostics.next}（查询：${model.diagnostics.sql}）` : "",
    /** 诊断面板要的全部信息（基表、定位方式、缺的主键列、不可编辑列）。 */
    diagnostics: model.diagnostics,
    /** 手动指定基表 / 定位列（没有主键或 SQL 结构判不出来时的出口）。 */
    applyTarget: model.applyTarget,
    clearTarget: model.clearTarget,
    forced: model.forced,
    count,
    /** 计划生成失败 / 有大文本预览被改：工具条显示原因，不要静默归零。 */
    planError, writeError,
    /** 待写回计划（含生成的 SQL 与参数）：预览弹窗直接展示，不再另算。 */
    changes,
    /** 定位列名：预览 diff 表按它显示「哪一行」。ROWID 定位时是 ["ROWID"]。 */
    pk: keyInfo.keys,
    addRow: () => { if (!saving) addRow(); },
    undoChange,
    dirty,
    saving,
    binarySqlForRow: (row: number, column: number) => {
      const field = sourceName(column);
      if (!field || !tableRef || model.forced || model.meta?.table !== tableRef) return null;
      const name = model.meta.all.find(name => name.toUpperCase() === field.toUpperCase());
      return name ? binaryRowSql(tableRef, columns.map((col, index) => ({ ...col, name: sourceName(index) ?? "" })), rows[row], model.meta.pk, name) : null;
    },
    save,
    reset: () => { setChanged(new Map()); setRemoved(new Set()); drafts.reset(); },
    /** 显示行（含写回覆盖与新增草稿行）：调用方直接拿它喂网格。 */
    rows: displayRows,
  };
}
