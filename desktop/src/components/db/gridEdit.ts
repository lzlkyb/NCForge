import type { Cell } from "../../lib/dbApi";
import type { GridRowHistory } from "../../lib/gridRowHistory";

/** 单元格位置：`r` 是原始行号（rows 下标），不是排序/筛选后的显示顺序。 */
export interface CellPos {
  r: number;
  c: number;
}

/**
 * 表页与可定位的 SQL 结果共用的草稿编辑能力。
 *
 * 行级增删只影响**显示**（行底色 + 行号标记）：`order`、`rows` 与复制/导出语义
 * 始终按真实行来，否则「看到的行」和「写回的行」会错位。
 */
export interface GridEdit {
  /**
   * 这一格能不能编辑。`row` 是原始行号：新增草稿行要允许填主键列，
   * 已有行的主键列则不能改（改了定位不到原行）。
   */
  canEdit: (col: number, row?: number) => boolean;
  /**
   * 这一格不能编辑的原因。整体可编辑的结果里也有锁住的列（定位列 / 只读类型 /
   * 大文本预览），双击它们同样要说一句，不能静默。不传 = 用整体 `blockedHint`。
   */
  blockedReason?: (col: number, row?: number) => string;
  /** 改过的格子：`行:列` → 新值。 */
  changed: Map<string, Cell>;
  onEdit: (row: number, col: number, value: Cell) => void;
  /** Includes text still inside an editor in navigation/discard guards. */
  onPendingChange?: (dirty: boolean) => void;
  /**
   * 显式恢复这一格原值；Esc 仅取消正在输入的内容。
   * 不传 = 这个结果不支持单格撤销。
   */
  onResetCell?: (row: number, col: number) => void;
  /** 一次改多格：粘贴一块、批量赋值。不传 = 只能逐格改。 */
  onEditMany?: (cells: { row: number; col: number; value: Cell }[]) => void;
  /** Other projections updated by the same source column, in callback application order. */
  relatedColumns?: (col: number) => number[];
  /** 复制这一行（克隆成新增行）。不传 = 这个结果不支持。 */
  onCloneRow?: (row: number) => void;
  onAddRow?: () => void;
  /** Batch row operations are captured as one local undo step. */
  onRowsAction?: (rows: number[], action: "delete" | "restore") => void;
  rowHistory?: GridRowHistory;
  /**
   * 行级状态：`added` 未写回的新增 / `deleted` 待删除 / `removed` 已写回删除。
   *
   * `removed` 只出现在「结果集是执行时的快照、写回后不重新查库」的场景（SQL 控制台）：
   * 库里已经删掉了，但这一行还在这份快照里。撤掉标记会让用户以为删除没生效、再删一次，
   * 所以必须有一个独立状态，视觉上与「待删除」区分开。
   */
  rowState?: (row: number) => "added" | "deleted" | "removed" | undefined;
  /** 右键「删除此行 / 恢复此行」。不传 = 这个结果不支持行级删除（表页无主键 / 只读）。 */
  onDeleteRow?: (row: number) => void;
  onRestoreRow?: (row: number) => void;
  /** 新增行草稿：草稿行不能删（还没进库），只能撤销。 */
  isDraftRow?: (row: number) => boolean;
  /** Stable identity for a new draft row whose displayed array changes on each input. */
  rowIdentity?: (row: number) => unknown;
}

/** 网格对外暴露的命令式入口（目前只有「焦点回到活动单元格」）。 */
export interface ResultGridApi {
  focusActive: () => void; goTo?: (rowIndex: number, columnIndex: number) => void;
  editCell?: (pos: CellPos) => void; pasteText?: (text: string) => boolean;
}
