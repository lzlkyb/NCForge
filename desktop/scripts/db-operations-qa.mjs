import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
/* global window, navigator, document, requestAnimationFrame */
const output = resolve("../docs/数据库操作习惯统一验收-2026-12-07");
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: "msedge", headless: true });
const checks = [], errors = [];
const record = name => checks.push(name);
const grid = p => p.locator('[role="grid"]:visible').first();
const cell = (p, r, c) => grid(p).locator(`[role="gridcell"][id$="-${r}-${c}"]`);
const item = (p, name) => p.getByRole("menuitem", { name, exact: true });
async function open(query) {
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  p.on("pageerror", e => errors.push(e.message));
  await p.addInitScript(() => {
    window.__copied = []; window.__pasteText = "";
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async text => { window.__copied.push(text); }, readText: async () => window.__pasteText } });
  });
  await p.goto(`http://127.0.0.1:1437/design/db-operations.html?${query}`, { waitUntil: "domcontentloaded" });
  await cell(p, 0, 2).waitFor({ timeout: 60000 });
  return p;
}
const head = (p, c) => grid(p).locator(`.dbx-header-action[data-column="${c}"]`);
const copied = p => p.evaluate(() => window.__copied.at(-1));
const copiedCount = p => p.evaluate(() => window.__copied.length);
async function copy(p, label) {
  const count = await copiedCount(p); await item(p, label).click();
  await p.waitForFunction(count => window.__copied.length > count, count);
  return copied(p);
}
async function menuFits(p) {
  const box = await p.getByRole("menu", { exact: true }).boundingBox(), size = p.viewportSize();
  assert(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width + 1 && box.y + box.height <= size.height + 1, "菜单超出视口");
}
async function capture(p, name) {
  await p.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})));
  });
  await p.screenshot({ path: resolve(output, name) });
}
let p;
try {
  for (const appearance of ["classic", "glass"]) for (const theme of ["light", "dark"]) for (const density of ["compact", "standard", "comfortable"]) {
    p = await open(`view=table&appearance=${appearance}&theme=${theme}&density=${density}`);
    await head(p, 2).click({ button: "right" }); await menuFits(p);
    assert.equal(await copy(p, "复制列名"), "ORG_NAME");
    await head(p, 2).click({ button: "right" }); assert.equal(await copy(p, "复制中文说明"), "采购组织");
    await head(p, 2).focus(); await p.keyboard.press("Shift+F10");
    assert(await item(p, "管理列…").isVisible()); await menuFits(p);
    if (density === "standard") await capture(p, `${appearance}-${theme}-列头菜单.png`);
    await p.keyboard.press("Escape"); assert.equal(await p.evaluate(() => document.activeElement?.getAttribute("data-column")), "2");
    assert.equal(await head(p, 2).locator("..").getAttribute("aria-sort"), null);
    await cell(p, 0, 0).click(); await p.keyboard.press("Shift+ArrowRight"); await cell(p, 0, 0).click({ button: "right" });
    const disabled = p.getByRole("menuitem", { name: /^设为 NULL/ });
    assert(await disabled.isDisabled()); await menuFits(p);
    assert(await disabled.locator(".wb-ctx-label").evaluate(el => el.scrollWidth <= el.clientWidth + 1), "禁用原因不应被截断");
    if (density === "standard") await capture(p, `${appearance}-${theme}-不可用原因.png`);
    record(`${appearance}/${theme}/${density} 列头复制、键盘菜单、Esc 焦点、边界、禁用原因不截断`); await p.close();
  }
  p = await open("view=table&appearance=glass");
  await cell(p, 0, 2).dblclick(); await p.locator(".dbx-gedit").fill("统一交互草稿"); await p.keyboard.press("Enter");
  await grid(p).focus(); await p.keyboard.press("Escape"); assert.equal(await cell(p, 0, 2).innerText(), "统一交互草稿");
  await p.keyboard.press("Control+z"); assert.equal(await cell(p, 0, 2).innerText(), "华东采购中心");
  await p.keyboard.press("Control+y"); assert.equal(await cell(p, 0, 2).innerText(), "统一交互草稿"); record("草稿 Esc 保留，Ctrl+Z/Y 撤销重做");
  await cell(p, 0, 2).click({ button: "right" }); assert.equal(await copy(p, "复制数据库原值（查询时快照）"), "华东采购中心");
  await cell(p, 0, 2).click({ button: "right" }); assert.equal(await copy(p, "复制"), "统一交互草稿"); record("当前值与数据库读取快照分开复制");
  await cell(p, 0, 2).click(); await p.keyboard.press("Shift+ArrowDown"); await cell(p, 0, 2).click({ button: "right" });
  assert(await item(p, "复制 2 个单元格").isVisible()); await menuFits(p);
  await capture(p, "选区菜单.png");
  const inSql = await copy(p, "复制为 IN 条件（选区）");
  assert(inSql.includes("统一交互草稿") && inSql.includes("华南采购中心") && !inSql.includes("苏州制造基地")); record("IN 只使用所选两格，不扩张整列");
  await cell(p, 0, 2).click({ button: "right" }); await item(p, "复制为…").click();
  const advanced = p.getByRole("dialog", { name: "高级复制", exact: true }); await advanced.waitFor();
  await advanced.getByLabel("输出格式", { exact: true }).selectOption("json");
  await advanced.getByRole("button", { name: "关闭", exact: true }).click();
  await p.getByRole("button", { name: "复制为", exact: true }).click(); await copy(p, "JSON");
  const count = await copiedCount(p); await p.getByRole("button", { name: /复制选区 2 行 × 1 列/ }).click();
  await p.waitForFunction(count => window.__copied.length > count, count); const text = await copied(p);
  assert(!text.startsWith("[") && !text.includes("ORG_NAME") && text.includes("统一交互草稿")); record("使用 JSON 后普通复制仍是无列名 TSV");
  await cell(p, 0, 0).click(); await p.keyboard.press("Shift+ArrowRight"); await cell(p, 0, 0).click({ button: "right" });
  const nullItem = p.getByRole("menuitem", { name: /^设为 NULL/ }); assert(await nullItem.isDisabled()); assert((await nullItem.getAttribute("aria-label")).includes("1/2 格可改"));
  assert(await nullItem.locator(".wb-ctx-label").evaluate(el => el.scrollWidth <= el.clientWidth + 1), "禁用原因不应被截断");
  await capture(p, "禁用原因.png");
  await p.keyboard.press("Escape"); record("含主键的 NULL 批量操作显示原因且整批阻止");
  await grid(p).locator('[role="rowheader"]').nth(0).click();
  await grid(p).locator('[role="rowheader"]').nth(1).click({ modifiers: ["Shift"] });
  const rowCopyCount = await copiedCount(p); await p.keyboard.press("Control+c");
  await p.waitForFunction(count => window.__copied.length > count, rowCopyCount);
  assert.equal((await copied(p)).split(/\r?\n/).length, 2); record("行号保有焦点时 Ctrl+C 复制两行");
  await grid(p).locator('[role="rowheader"]').nth(0).click({ button: "right" });
  await menuFits(p); await capture(p, "行头菜单.png");
  assert(await item(p, "复制行（2 行）").isVisible()); await item(p, "删除选中 2 行（仅标记）").click();
  assert.equal(await grid(p).locator('.dbx-grow[data-state="deleted"]').count(), 2);
  await grid(p).focus(); await p.keyboard.press("Control+z"); assert.equal(await grid(p).locator('.dbx-grow[data-state="deleted"]').count(), 0);
  await p.keyboard.press("Control+y"); assert.equal(await grid(p).locator('.dbx-grow[data-state="deleted"]').count(), 2); record("多行右键保留选区，批量删除一次撤销重做");
  await p.keyboard.press("Control+s"); await p.locator(".dbx-writeback-review").waitFor();
  assert.equal(await p.evaluate(() => window.__dbReview.calls.filter(c => /^db_exec/.test(c.cmd) && /^(update|insert|delete)\s/i.test(c.sql ?? "")).length), 0);
  record("草稿行操作和 Ctrl+S 复核前均无 DML；写回、事务保护保留"); await p.close();
  p = await open("view=table");
  const tree = p.locator(".dbx-tree"), supplier = tree.locator(".dbx-trow").filter({ hasText: "bd_supplier" }).first();
  const tabs = await p.evaluate(() => window.__dbReview.snapshot().tabs.length); await supplier.click();
  assert.equal(await p.evaluate(() => window.__dbReview.snapshot().tabs.length), tabs);
  await supplier.locator('span[aria-hidden="true"]').first().click();
  const field = tree.locator(".dbx-trow").filter({ hasText: "ORG_NAME".toLowerCase() }).first(); await field.waitFor();
  await field.click({ button: "right" }); assert.equal(await copy(p, "复制列名"), "ORG_NAME");
  await field.press("Enter"); await p.getByRole("dialog", { name: "列信息", exact: true }).waitFor();
  await capture(p, "字段信息.png"); await p.keyboard.press("Escape");
  await supplier.dblclick(); await p.waitForFunction(n => window.__dbReview.snapshot().tabs.length > n, tabs);
  record("对象树单击选择、双击打开、字段菜单、Enter 列信息"); await p.close();
  p = await open("query=editable&appearance=classic&theme=dark");
  await cell(p, 0, 2).dblclick(); await p.locator(".dbx-gedit").fill("SQL 结果草稿"); await p.keyboard.press("Enter");
  await grid(p).focus(); await p.keyboard.press("Control+z"); assert.equal(await cell(p, 0, 2).innerText(), "华东采购中心");
  await p.keyboard.press("Control+y"); assert.equal(await cell(p, 0, 2).innerText(), "SQL 结果草稿");
  await head(p, 2).click({ button: "right" }); assert.equal(await copy(p, "复制列名"), "ORG_NAME");
  record("SQL 结果与表页共享列菜单和撤销重做契约"); await p.close();
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: checks.length, checks, errors }, null, 2));
} catch (error) {
  errors.push(String(error)); if (p && !p.isClosed()) await p.screenshot({ path: resolve(output, "failure.png") }).catch(() => {});
  console.error(error); process.exitCode = 1;
} finally {
  await writeFile(resolve(output, "report.json"), JSON.stringify({ checks, errors }, null, 2)); await browser.close();
}
