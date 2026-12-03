import { createRoot } from "react-dom/client";
import { ResultGrid } from "../components/db/ResultGrid";
import type { Cell, ColumnMeta } from "../lib/dbApi";
import "../db-console.css";
import "../db-grid-inspector.css";

/**
 * 结果网格的横向滚动样本（只为了复现与盯住「拖滚动条露白」）。
 *
 * `?wide=N&rows=M` 造 N 列宽表。列预算内网格不虚拟化（全部列常驻），超出预算才回退到
 * 列窗口 —— 两条路都要能在这里跑起来，`scripts/grid-horizontal-acceptance.mjs` 会对
 * 同一个页面做逐位置采样。
 */
const params = new URLSearchParams(location.search);
const wide = Number(params.get("wide") ?? 100);
const rowCount = Number(params.get("rows") ?? 200);

const columns: ColumnMeta[] = Array.from({ length: wide }, (_, i) => (
  i === 0
    ? { name: "ID", type: "NUMBER", precision: 10, scale: 0 }
    : { name: `F${i}`, type: "VARCHAR2", precision: 40, scale: 0 }
));
const rows: Cell[][] = Array.from({ length: rowCount }, (_, r) => columns.map((_, c) => (
  c === 0 ? r + 1 : `R${r}-C${c}`
)));
const order = rows.map((_, i) => i);
const visible = columns.map((_, i) => i);

createRoot(document.getElementById("root")!).render(
  <div style={{ display: "flex", width: "100%", height: "100%" }}>
    <ResultGrid columns={columns} rows={rows} order={order} sort={null} onSort={() => {}}
      sel={null} onSel={() => {}} selection={null} visible={visible} frozen={[]}
      widthOverrides={{}} onWidths={() => {}} />
  </div>,
);
