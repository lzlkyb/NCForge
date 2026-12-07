// Render the actual database workbench against a deterministic Oracle fixture.
/* global URLSearchParams, location, document, MouseEvent */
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
  url: "jdbc:oracle:thin:@preview.invalid:1521/nc", user: "NC_TEST", autoCommit: params.get("commit") === "auto", engine: "rust", hasPassword: true };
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
const demoSql = params.get("query") === "editable" ? "SELECT * FROM NC_TEST.PO_ARRIVEORDER;" : [
  "SELECT a.vbillcode, a.dbilldate, o.name AS org_name,",
  "       s.name AS supplier_name, b.nnum, b.nmoney, a.bill_status",
  "FROM po_arriveorder a",
  "JOIN po_arriveorder_b b ON b.pk_arriveorder = a.pk_arriveorder",
  "LEFT JOIN org_orgs o ON o.pk_org = a.pk_org",
  "LEFT JOIN bd_supplier s ON s.pk_supplier = a.pk_supplier",
  "WHERE a.dr = 0 AND a.dbilldate >= '2026-11-01'",
  "ORDER BY a.dbilldate DESC;",
].join("\n");
const states = new Map();
const committed = rows.map(row => [...row]);
const session = slot => {
  const key = slot || "primary";
  if (!states.has(key)) states.set(key, { rows: committed.map(row => [...row]), tx: { autoCommit: conn.autoCommit, statements: 0, rows: 0, since: 0 } });
  return states.get(key);
};
const tx = slot => ({ ...session(slot).tx });
const calls = [];
window.__dbReview = { calls, transaction: slot => tx(slot), rows: slot => session(slot).rows.map(row => [...row]) };
// Browser acceptance controls only: production components consume real task state.
const heldQueries = [], queryFlights = new Map();
window.__dbReview.query = { hold: params.get("queryHold") === "1", complete: (outcome = "success") => heldQueries.shift()?.(outcome) };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let readOnly = false;
mockWindows("main");
mockIPC(async (cmd, args) => {
  calls.push({ cmd, ...args });
  switch (cmd) {
    case "get_config": return { workspace_root: null, nc_home: null, autostart_enabled: false, lang_enabled: false, lang_auto_start: false, linked_overrides: [], auto_compile: false, deploy_on_start: false };
    case "get_app_info": return { version: "0.6.0", platform: "windows", running: false };
    case "workspace_recent": case "resources_status": return [];
    case "get_autostart": return false;
    case "server_status": case "client_status": return { state: "stopped" };
    case "db_conn_list": return [conn];
    case "db_connect": return { url: conn.url, user: conn.user, schema: "NC_TEST", autoCommit: conn.autoCommit };
    case "db_cached_tables": return { tables: [], fetchedAt: 0 };
    case "db_caps": return { engine: "rust", connected: true, cancel: true, stats: true };
    case "db_slot_acquire": return { slot: "review-sql-slot", tx: tx() };
    case "db_read_only":
      if (typeof args.enabled === "boolean") readOnly = args.enabled;
      return { readOnly, tx: tx() };
    case "db_tx": {
      const state = session(args.slot);
      if (args.action === "commit" || args.action === "rollback") {
        if (args.action === "commit") committed.splice(0, committed.length, ...state.rows.map(row => [...row]));
        else state.rows = committed.map(row => [...row]);
        state.tx = { ...state.tx, statements: 0, rows: 0, since: 0 };
      }
      return { tx: tx(args.slot), alive: true, active: state.tx.statements > 0 };
    }
    case "db_cancel": { const flight = queryFlights.get(args.slot || "primary"); if (flight) flight.cancelled = true; return null; }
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
      const state = session(args.slot), sql = args.sql ?? "";
      if (/^(update|delete|insert)\s/i.test(sql)) {
        if (params.get("failWrite") === "1") throw new Error("ORA-00001: 模拟写回失败，草稿保留");
        if (params.get("conflict") === "1") return { kind: "update", updateCount: 0, ms: 1, tx: tx(args.slot) };
        const values = args.params ?? [];
        const key = sql.match(/\bVBILLCODE\s*=\s*:(\d+)/i);
        const row = key ? state.rows.find(row => row[0] === values[Number(key[1]) - 1]) : null;
        if (/^update/i.test(sql) && row) {
          for (const setter of sql.match(/\bset\s+(.+?)\s+where\b/i)[1].split(",")) {
            const match = setter.match(/(\w+)\s*=\s*:(\d+)/);
            const col = columns.findIndex(col => col.name.toUpperCase() === match?.[1].toUpperCase());
            if (col >= 0) row[col] = values[Number(match[2]) - 1];
          }
        } else if (/^delete/i.test(sql) && row) state.rows.splice(state.rows.indexOf(row), 1);
        else if (/^insert/i.test(sql)) {
          const row = columns.map(() => null);
          sql.match(/\(([^)]+)\)\s*values/i)[1].split(",").forEach((name, i) => {
            const c = columns.findIndex(col => col.name.toUpperCase() === name.trim().toUpperCase());
            if (c >= 0) row[c] = values[i];
          });
          state.rows.push(row);
        } else return { kind: "update", updateCount: 0, ms: 1, tx: tx(args.slot) };
        if (state.tx.autoCommit) committed.splice(0, committed.length, ...state.rows.map(row => [...row]));
        else state.tx = { ...state.tx, statements: state.tx.statements + 1, rows: state.tx.rows + 1, since: Date.now() };
        return { kind: "update", updateCount: 1, ms: 1, tx: tx(args.slot) };
      }
      const consoleQuery = /as org_name/i.test(args.sql ?? "");
      const flight = { cancelled: false }, flightKey = args.slot || "primary";
      queryFlights.set(flightKey, flight);
      let outcome = "success";
      if (window.__dbReview.query.hold) outcome = await new Promise(resolve => heldQueries.push(resolve));
      else await delay(params.has("queryDelay") ? Math.max(0, Math.min(15000, Number(params.get("queryDelay")) || 0)) : consoleQuery ? 850 : 180);
      if (queryFlights.get(flightKey) === flight) queryFlights.delete(flightKey);
      if (outcome === "failed") throw new Error("ORA-00942: 表或视图不存在");
      if (outcome === "cancelled" || flight.cancelled && outcome !== "actual-success") throw new Error("ORA-01013: user requested cancel");
      const count = consoleQuery ? 7 : 8;
      const lookup = sql.match(/\bwhere\s+VBILLCODE\s*=\s*:(\d+)/i);
      const resultRows = lookup ? state.rows.filter(row => row[0] === args.params?.[Number(lookup[1]) - 1]) : state.rows;
      return { kind: "rows", columns: columns.slice(0, count), rows: resultRows.map(row => row.slice(0, count)),
        hasMore: false, ms: 42, output: [], tx: tx(args.slot) };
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

// Share the browser QA's startup budget; a busy renderer must not exhaust an earlier fixture-only timer.
const readyUntil = Date.now() + 45000;
async function waitFor(find, stage) {
  while (Date.now() < readyUntil) {
    const element = find();
    if (element) return element;
    await delay(50);
  }
  throw new Error("设计稿未能载入数据库工作台：" + stage);
}

await import("../main.tsx");
const store = await import("../lib/dbStore.ts");
window.__dbReview.snapshot = () => store.getDb();
await store.loadConns();
await store.connect(conn.id);
const nav = await waitFor(() => [...document.querySelectorAll(".app-side button")]
  .find(button => (button.getAttribute("aria-label") || button.textContent.trim()).startsWith("数据库")), "数据库导航");
nav.click();
const treeToggle = await waitFor(() => document.querySelector("#dbx-conn-review-oracle"), "连接树");
if (treeToggle.getAttribute("aria-expanded") === "false") treeToggle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
if (!tableView) {
  await waitFor(() => document.querySelector(".dbx-editor .view-line"), "SQL 编辑器");
  const run = await waitFor(() => document.querySelector(".dbx-run-action:enabled"), "执行入口");
  run.click();
}
