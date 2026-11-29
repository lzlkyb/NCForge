/* global window */
import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";

const origin = process.env.GLASS_PREVIEW_URL || "http://localhost:1420";
const sql = "SELECT a.vbillcode, b.nlineno, b.nnum FROM po_arriveorder a JOIN po_arriveorder_b b ON b.pk_arriveorder = a.pk_arriveorder WHERE a.vbillcode = :bill_no AND b.nlineno = :line_no";
const bootstrap = `
import { mockIPC, mockWindows } from '/node_modules/@tauri-apps/api/mocks.js';
mockWindows("main");
window.reviewCalls = [];
const names = { po_arriveorder: "采购到货单", po_arriveorder_b: "采购到货单明细" };
const columns = ["VBILLCODE", "NLINENO", "NNUM"].map((name, i) => ({ name, type: i ? "NUMBER" : "VARCHAR2", precision: 10, scale: 0 }));
const conns = ["test", "prod"].map(id => ({ id, name: id === "test" ? "NC 测试库" : "NC 生产库",
  env: id, source: "manual", url: "jdbc:oracle:thin:@fixture.invalid:1521/" + id,
  user: "NC_" + id.toUpperCase(), autoCommit: false, engine: "rust", hasPassword: true }));
const tx = () => ({ autoCommit: false, statements: 0, rows: 0, since: 0 });
const schemas = Object.fromEntries(conns.map(conn => [conn.id, conn.user]));
mockIPC((cmd, args) => {
  const conn = conns.find(conn => conn.id === args?.id);
  switch (cmd) {
    case "get_config": return { workspace_root: null, nc_home: null, autostart_enabled: false, lang_enabled: false };
    case "get_app_info": return { version: "0.6.0", platform: "windows", running: false };
    case "workspace_recent": case "resources_status": return [];
    case "get_autostart": return false;
    case "db_conn_list": return conns;
    case "db_connect": return { url: conn.url, user: conn.user, schema: schemas[conn.id], autoCommit: false };
    case "db_cached_tables": return { tables: [], fetchedAt: 0 };
    case "db_caps": return { engine: "rust", connected: true, cancel: true };
    case "db_slot_acquire": return { slot: "sql-" + conn.id, tx: tx() };
    case "db_set_schema": schemas[conn.id] = args.schema; return { schema: args.schema };
    case "db_read_only": return { readOnly: false, tx: tx() };
    case "db_meta":
      if (args.kind === "schemas") return { current: schemas[conn.id], schemas: [conn.user, "OTHER"], user: conn.user };
      if (args.kind === "tables") return { tables: Object.keys(names).map(name => ({ name: name.toUpperCase(), kind: "TABLE" })) };
      if (args.kind === "ncNames") return { names };
      if (args.kind === "objects") return { objects: [] };
      return { columns };
    case "nc_md_dict": return { tables: [], missing: [], tableCount: 0, columnCount: 0 };
    case "db_exec_result": case "db_exec_bound":
      window.reviewCalls.push({ cmd, args });
      return { kind: "rows", columns, rows: [[args.params?.[0], 1, conn.id === "test" ? 48 : 52]],
        hasMore: false, ms: 2, output: [], tx: tx() };
    case "plugin:window|is_visible": return true;
    default: return null;
  }
}, { shouldMockEvents: true });
localStorage.setItem("ncforge-db-tabs", JSON.stringify({ active: "arrival", tabs: [
  { id: "arrival", kind: "sql", connId: "test", title: "SQL 1", sql: ${JSON.stringify(sql)} },
] }));
await import("/src/main.tsx");
const store = await import("/src/lib/dbStore.ts");
await store.loadConns();
await store.connect("test");
window.reviewFixtureReady = true;
`;

test("采购到货复查从结果保存模板，经历史换库和参数后核对差异", async () => {
  const browser = await chromium.launch({ headless: true, channel: "msedge" });
  try {
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route(origin + "/", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace(/<script type="module" src="\/src\/main\.tsx[^"]*"><\/script>/, '<script type="module">' + bootstrap + '</script>');
      assert.ok(body.includes("reviewFixtureReady"));
      await route.fulfill({ response, body });
    });
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.reviewFixtureReady, null, { timeout: 60000 });
    await page.locator(".app-side").getByRole("button", { name: /^数据库/ }).click();
    const run = () => page.locator(".dbx-console:visible .dbx-run-action").click();
    const calls = () => page.evaluate(() => window.reviewCalls);
    const parameters = page.getByRole("dialog", { name: "填写查询参数" });
    const number = parameters.getByLabel("参数 line_no 类型");
    const bill = parameters.getByLabel(":bill_no", { exact: true });
    const line = parameters.getByLabel(":line_no", { exact: true });
    await run();
    await bill.fill("DH-INITIAL");
    await number.selectOption("number");
    await line.fill("1");
    await parameters.getByRole("button", { name: "执行查询" }).click();
    await page.getByRole("gridcell", { name: "DH-INITIAL", exact: true }).waitFor();

    await page.getByRole("button", { name: "显示选项", exact: true }).click();
    await page.getByRole("menuitem", { name: /结果列布局/ }).click();
    const layout = page.getByRole("dialog", { name: "结果列布局" });
    await layout.locator("label").filter({ hasText: "NNUM" }).locator("input").uncheck();
    await layout.getByRole("button", { name: "完成", exact: true }).click();
    const openResultAction = async name => {
      const button = page.getByRole("button", { name, exact: true });
      if (!await button.isVisible()) await page.locator(".dbx-result-secondary > summary").filter({ visible: true }).click();
      await button.click();
    };
    const openSource = () => openResultAction("查看查询来源");
    await openSource();
    await page.getByRole("dialog", { name: "查询来源" }).getByRole("button", { name: "保存为模板" }).click();
    const save = page.getByRole("dialog", { name: "保存为查询模板" });
    await save.getByLabel("模板名称").fill("按到货单号及行号核对");
    assert.equal(await save.getByLabel("参数 line_no 类型").inputValue(), "number");
    await save.getByRole("button", { name: "保存模板" }).click();
    assert.deepEqual(await page.evaluate(() => JSON.parse(window.localStorage.getItem("ncforge-db-snippets"))[0].parameterTypes),
      { bill_no: "text", line_no: "number" });
    assert.equal((await page.evaluate(() => window.localStorage.getItem("ncforge-db-snippets"))).includes("DH-INITIAL"), false);

    await page.getByRole("button", { name: "更多数据库操作" }).click();
    await page.getByRole("menuitem", { name: "执行历史" }).click();
    await page.getByLabel("搜索历史").fill("按到货单号及行号核对");
    await page.locator(".dbx-hitem").filter({ hasText: "按到货单号及行号核对" }).getByRole("button", { name: "复查" }).click();
    const review = page.getByRole("dialog", { name: "复查查询", exact: true });
    await review.getByRole("button", { name: "打开复查草稿" }).click();
    await review.waitFor({ state: "hidden" });
    assert.equal((await calls()).length, 1);
    await run();
    assert.equal(await number.inputValue(), "number");
    assert.equal(await bill.inputValue(), "");
    assert.equal(await line.inputValue(), "");
    await bill.fill("DH-RECHECK");
    await line.fill("1");
    await parameters.getByRole("button", { name: "执行查询" }).click();
    await page.getByRole("gridcell", { name: "DH-RECHECK", exact: true }).waitFor();
    assert.equal(await page.getByRole("gridcell", { name: "52", exact: true }).count(), 0);
    assert.equal(await page.getByRole("gridcell", { name: "48", exact: true }).count(), 0);
    await openResultAction("固定当前结果为对照 A");

    await openSource();
    await page.getByRole("dialog", { name: "查询来源" }).getByRole("button", { name: "复查", exact: true }).click();
    await review.getByLabel("复查目标").selectOption("conn:prod");
    await review.getByRole("button", { name: "连接并核对 schema" }).click();
    await review.getByText(/NC 生产库.*NC_PROD/, { exact: false }).last().waitFor();
    assert.equal((await calls()).length, 2);
    await review.getByRole("button", { name: "打开复查草稿" }).click();
    await review.waitFor({ state: "hidden" });
    assert.equal((await calls()).length, 2);
    await run();
    await parameters.getByText(/NC 生产库.*NC_PROD/).waitFor();
    assert.equal(await bill.inputValue(), "");
    await bill.fill("DH-RECHECK");
    await line.fill("1");
    await parameters.getByRole("button", { name: "执行查询" }).click();
    await page.getByRole("gridcell", { name: "DH-RECHECK", exact: true }).waitFor();
    assert.deepEqual((await calls()).map(({ cmd, args }) => [cmd, args.id, args.params]), [
      ["db_exec_bound", "test", ["DH-INITIAL", { number: "1" }]],
      ["db_exec_bound", "test", ["DH-RECHECK", { number: "1" }]],
      ["db_exec_bound", "prod", ["DH-RECHECK", { number: "1" }]],
    ]);
    await openResultAction("比对当前结果与对照 A");
    const comparison = page.getByRole("region", { name: "查询结果比对" });
    await comparison.getByLabel("VBILLCODE", { exact: true }).check();
    await comparison.getByText("显示 1 / 1 条差异", { exact: true }).waitFor();
    await comparison.getByRole("gridcell", { name: "NNUM · A 对照值：48", exact: true }).waitFor();
    await comparison.getByRole("gridcell", { name: "NNUM · B 当前值：52", exact: true }).waitFor();

    await comparison.getByRole("button", { name: "返回查询" }).click();
    await page.locator(".dbx-console:visible .dbx-review-target").getByText(/NC_PROD/).waitFor();
    await page.getByRole("button", { name: "显示选项", exact: true }).click();
    await page.getByRole("menuitem", { name: /结果列布局/ }).click();
    await layout.locator("label").filter({ hasText: "NNUM" }).locator("input").check();
    await layout.getByRole("button", { name: "完成", exact: true }).click();
    await run();
    await bill.fill("DH-NEXT");
    await line.fill("1");
    await parameters.getByRole("button", { name: "执行查询" }).click();
    await page.getByRole("gridcell", { name: "DH-NEXT", exact: true }).waitFor();
    await page.getByRole("gridcell", { name: "52", exact: true }).waitFor();
    await page.locator(".dbx-console:visible .dbx-schema-chip").click();
    await page.getByText("OTHER", { exact: true }).click();
    await page.locator(".dbx-console:visible .dbx-review-target").getByText(/请核对复查目标.*NC_PROD/).waitFor();
    await run();
    assert.equal(await parameters.count(), 0);
    assert.equal((await calls()).length, 4);
    await page.getByRole("button", { name: "更换复查目标" }).click();
    await review.getByRole("button", { name: "切回原 schema" }).click();
    await review.getByRole("button", { name: "打开复查草稿" }).click();
    await review.waitFor({ state: "hidden" });
    assert.equal((await calls()).length, 4);

    await page.getByRole("button", { name: "更多数据库操作" }).click();
    await page.getByRole("menuitem", { name: "回放 .sql 文件" }).click();
    const replay = page.getByRole("dialog", { name: "回放 SQL 脚本" });
    await replay.locator('input[type="file"]').setInputFiles({ name: "导入到货单.sql", mimeType: "text/plain", buffer: Buffer.from(sql) });
    await replay.getByRole("button", { name: "导入为查询模板" }).click();
    assert.equal(await save.getByLabel("模板名称").inputValue(), "导入到货单");
    await save.getByRole("button", { name: "保存模板" }).click();
    assert.equal(await replay.getByRole("button", { name: "开始回放" }).isDisabled(), true);
    assert.equal((await calls()).length, 4);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
