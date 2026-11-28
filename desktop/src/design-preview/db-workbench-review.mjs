// Render the actual database workbench against a deterministic Oracle fixture.
/* global URLSearchParams, location, document */
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";

const params = new URLSearchParams(location.search);
const tableId = "review-table", sqlId = "review-sql";
const tableView = params.get("view") === "table";
const startTab = tableView ? tableId : sqlId;
const density = params.get("density");
const style = params.get("appearance") === "glass" ? "glass" : "classic";
localStorage.setItem("theme", params.get("theme") === "dark" ? "dark" : "light");
localStorage.setItem("ncforge.ui-style", style);
localStorage.setItem("ncforge.ui-density", ["compact", "standard", "comfortable"].includes(density) ? density : "standard");
localStorage.setItem("ncforge-rail-expanded", "0");
localStorage.setItem("ncforge-db-result-height", "350");

const conn = { id: "review-oracle", name: "NC 测试库", env: "test", source: "manual",
  url: "jdbc:oracle:thin:@preview.invalid:1521/nc", user: "NC_TEST", autoCommit: false, engine: "rust", hasPassword: true };
const tables = {
  po_arriveorder: "采购到货单",
  po_arriveorder_b: "采购到货单明细",
  bd_supplier: "供应商",
  org_orgs: "业务组织",
  so_saleorder: "销售订单",
};
const column = (name, type, zh, pk = false) => ({ name, type, full: type, zh, pk, nullable: !pk });
const columns = [
  column("VBILLCODE", "VARCHAR2", "到货单号", true),
  column("DBILLDATE", "DATE", "到货日期"),
  column("ORG_NAME", "VARCHAR2", "采购组织"),
  column("SUPPLIER_NAME", "VARCHAR2", "供应商"),
  column("NNUM", "NUMBER", "到货数量"),
  column("NMONEY", "NUMBER", "含税金额"),
  column("BILL_STATUS", "VARCHAR2", "单据状态"),
  column("DR", "NUMBER", "删除标记"),
];
const rows = Array.from({ length: 28 }, (_, i) => [
  `DH2611${String(1085 - i).padStart(4, "0")}`,
  `2026-11-${String(28 - Math.floor(i / 2)).padStart(2, "0")}`,
  ["华东采购中心", "华南采购中心", "苏州制造基地", "杭州事业部"][i % 4],
  ["苏州恒远精密", "杭州澄明电子", "宁波辰越工业", "上海嘉实材料", "无锡新源机电"][i % 5],
  [48, 120, 36, 240, 16, 92, 75, 64][i % 8],
  (15340 + (i * 4349) % 46251 + (i % 3) * 0.25).toFixed(2),
  ["已审核", "已审核", "待审核", "已审核", "已收货"][i % 5],
  0,
]);
const demoSql = [
  "SELECT a.vbillcode, a.dbilldate, o.name AS org_name,",
  "       s.name AS supplier_name, b.nnum, b.nmoney, a.bill_status",
  "FROM po_arriveorder a",
  "JOIN po_arriveorder_b b ON b.pk_arriveorder = a.pk_arriveorder",
  "LEFT JOIN org_orgs o ON o.pk_org = a.pk_org",
  "LEFT JOIN bd_supplier s ON s.pk_supplier = a.pk_supplier",
  "WHERE a.dr = 0 AND a.dbilldate >= '2026-11-01'",
  "ORDER BY a.dbilldate DESC;",
].join("\n");
const tx = () => ({ autoCommit: false, statements: 0, rows: 0, since: 0 });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let cancelled = false, readOnly = false;
mockWindows("main");
mockIPC(async (cmd, args) => {
  switch (cmd) {
    case "get_config": return { workspace_root: null, nc_home: null, autostart_enabled: false, lang_enabled: false, lang_auto_start: false, linked_overrides: [], auto_compile: false, deploy_on_start: false };
    case "get_app_info": return { version: "0.6.0", platform: "windows", running: false };
    case "workspace_recent": case "resources_status": return [];
    case "get_autostart": return false;
    case "server_status": case "client_status": return { state: "stopped" };
    case "db_conn_list": return [conn];
    case "db_connect": return { url: conn.url, user: conn.user, schema: "NC_TEST", autoCommit: false };
    case "db_cached_tables": return { tables: [], fetchedAt: 0 };
    case "db_caps": return { engine: "rust", connected: true, cancel: true, stats: true };
    case "db_slot_acquire": return { slot: "review-sql-slot", tx: tx() };
    case "db_read_only":
      if (args.enabled !== null) readOnly = args.enabled;
      return { readOnly, tx: tx() };
    case "db_tx": return { tx: tx() };
    case "db_cancel": cancelled = true; return null;
    case "db_meta":
      if (args.kind === "schemas") return { schemas: ["NC_TEST"], current: "NC_TEST", user: "NC_TEST" };
      if (args.kind === "tables") return { tables: Object.keys(tables).map(name => ({ name: name.toUpperCase(), kind: "TABLE" })) };
      if (args.kind === "columns") return { columns };
      if (args.kind === "ncNames") return { names: tables };
      if (args.kind === "indexes") return { indexes: [{ name: "PK_PO_ARRIVEORDER", unique: true, columns: ["VBILLCODE"] }] };
      if (args.kind === "ddl") return { ddl: "CREATE TABLE PO_ARRIVEORDER (VBILLCODE VARCHAR2(40) PRIMARY KEY, DBILLDATE DATE);" };
      return {};
    case "db_relations": return { foreign: { kind: "rows", columns: [], rows: [], hasMore: false },
      references: { kind: "rows", columns: [], rows: [], hasMore: false }, notes: [], sharedSession: false };
    case "nc_md_dict": return { tables: [], missing: [], tableCount: 0, columnCount: 0 };
    case "db_exec": case "db_exec_bound": case "db_exec_result": {
      const consoleQuery = /as org_name/i.test(args.sql ?? "");
      cancelled = false;
      await delay(consoleQuery ? 850 : 180);
      if (cancelled) throw new Error("查询已取消");
      const count = consoleQuery ? 7 : 8;
      return { kind: "rows", columns: columns.slice(0, count), rows: rows.map(row => row.slice(0, count)),
        hasMore: false, ms: 42, output: [], tx: tx() };
    }
    case "db_more_result": return { kind: "rows", columns, rows: [], hasMore: false };
    case "plugin:window|is_visible": return true;
    case "plugin:window|is_maximized": return false;
    default: return null;
  }
}, { shouldMockEvents: true });

localStorage.setItem("ncforge-db-tabs", JSON.stringify({
  tabs: [
    { kind: "sql", id: sqlId, title: "SQL 1", connId: conn.id, sql: demoSql, maxRows: 500, timeoutSec: 60, results: [], view: null },
    { kind: "table", id: tableId, connId: conn.id, table: "PO_ARRIVEORDER", sub: "data" },
  ], active: startTab,
}));

async function waitFor(find) {
  for (let attempt = 0; attempt < 240; attempt++) {
    const element = find();
    if (element) return element;
    await delay(50);
  }
  throw new Error("设计稿未能载入数据库工作台。");
}

await import("../main.tsx");
const store = await import("../lib/dbStore.ts");
await store.loadConns();
await store.connect(conn.id);
const nav = await waitFor(() => [...document.querySelectorAll(".app-side button")]
  .find(button => (button.getAttribute("aria-label") || button.textContent.trim()).startsWith("数据库")));
nav.click();
const treeToggle = await waitFor(() => document.querySelector("#dbx-conn-review-oracle"));
if (treeToggle.getAttribute("aria-expanded") === "false") treeToggle.click();
if (!tableView) {
  await waitFor(() => document.querySelector(".dbx-editor .view-line"));
  const run = await waitFor(() => document.querySelector(".dbx-run-action:enabled"));
  run.click();
}
