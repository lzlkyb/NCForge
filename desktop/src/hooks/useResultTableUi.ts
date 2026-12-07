import { useCallback, useState } from "react";
import type { ContextMenuItem } from "../components/workspace/ContextMenu";

export interface ResultTableUi {
  filterOpen: boolean;
  columnOpen: boolean;
  columnFilter: number | null;
  /** 单元格详情面板（F4 / 右键 / 工具栏按钮）。 */
  detail: boolean;
  menu: { x: number; y: number; items: ContextMenuItem[] } | null;
  fillOpen: boolean;
  jump: { row: string; column: string } | null;
  keyDetail: number | null;
}

/**
 * 当前结果的筛选、列布局、详情、菜单与定位状态。
 *
 * 合成一个状态袋而不是六个 useState：它们同属「这一份结果的界面状态」，
 * 选区变化时要一起联动（`detail`/`menu` 收掉），分开写容易漏。
 * 从 `ResultTable` 抽出来同时守 300 行体量红线。
 */
export function useResultTableUi() {
  const [ui, setUi] = useState<ResultTableUi>({ filterOpen: false, columnOpen: false, columnFilter: null, detail: false, menu: null, fillOpen: false, jump: null, keyDetail: null });
  const setColumnFilter = useCallback((columnFilter: number | null) => setUi(v => v.columnFilter === columnFilter ? v : ({ ...v, columnFilter })), []);
  const setFilterOpen = (value: boolean | ((v: boolean) => boolean)) => setUi(v => ({ ...v, filterOpen: typeof value === "function" ? value(v.filterOpen) : value }));
  const setColumnOpen = (columnOpen: boolean) => setUi(v => ({ ...v, columnOpen }));
  const setDetail = useCallback((detail: boolean) => setUi(v => ({ ...v, detail })), []);
  const setMenu = useCallback((menu: ResultTableUi["menu"]) => setUi(v => ({ ...v, menu })), []);
  const setFillOpen = (fillOpen: boolean) => setUi(v => ({ ...v, fillOpen }));
  const setJump = (jump: ResultTableUi["jump"]) => setUi(v => ({ ...v, jump }));
  const setKeyDetail = useCallback((keyDetail: number | null) => setUi(v => v.keyDetail === keyDetail ? v : ({ ...v, keyDetail })), []);
  return { ...ui, setFilterOpen, setColumnOpen, setColumnFilter, setDetail, setMenu, setFillOpen, setJump, setKeyDetail };
}
