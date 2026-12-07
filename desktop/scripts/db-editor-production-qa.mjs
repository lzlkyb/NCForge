/* global window, document, innerWidth, DataTransfer, ClipboardEvent */
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const output = fileURLToPath(new URL("../../docs/数据库编辑区实施验收/", import.meta.url));
await mkdir(output, { recursive: true });
const checks = [], errors = [];
const browser = await chromium.launch({ headless: true, channel: "msedge" });
const base = "http://127.0.0.1:1437/db-workbench-review.html";
const record = (name, detail = true) => { checks.push({ name, detail }); console.log("PASS: " + name); };
const writes = p => p.evaluate(() => window.__dbReview.calls.filter(c => /^db_exec/.test(c.cmd) && /^(update|insert|delete)\s/i.test(c.sql ?? "")));
async function page(query, size = { width: 1440, height: 900 }) {
  const p = await browser.newPage({ viewport: size, deviceScaleFactor: 1 });
  p.on("pageerror", error => errors.push(error.stack ?? error.message));
  await p.goto(base + "?" + query, { waitUntil: "domcontentloaded", timeout: 60000 });
  await p.locator('[role="grid"]').first().waitFor({ timeout: 45000 });
  return p;
}
const cell = (p, row, col) => p.locator('[role="gridcell"][id$="-' + row + '-' + col + '"]').first();
async function edit(p, value) {
  await cell(p, 0, 2).dblclick();
  await p.locator(".dbx-gedit").fill(value);
}
async function review(p) {
  await p.keyboard.press("Control+s");
  await p.locator(".dbx-writeback-review").waitFor();
}
async function fits(p, name) {
  assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + " page overflow");
  const box = await p.locator(".dbx-writeback-review footer .pri").boundingBox();
  const size = p.viewportSize();
  assert(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width && box.y + box.height <= size.height, name + " write button outside viewport");
  record(name + " 布局与主按钮可达");
}
async function paste(p, text) {
  await p.locator('[role="grid"]').first().evaluate((grid, text) => {
    const data = new DataTransfer(); data.setData("text/plain", text);
    grid.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
  }, text);
}
try {
  let p = await page("view=table");
  await edit(p, "华东采购中心 · 最新输入"); await review(p);
  assert((await p.locator(".dbx-writeback-review").innerText()).includes("华东采购中心 · 最新输入"));
  assert.equal((await writes(p)).length, 0); record("表页 Ctrl+S 收拢最新输入且不直接发 DML");
  assert.equal(await p.locator(".dbx-writeback-bar").count(), 0); record("复核展开时没有第二组重复写回按钮");
  await p.getByRole("button", { name: "SQL 预览", exact: true }).click();
  const sql = await p.locator(".dbx-review-sql").innerText();
  assert.match(sql, /update\s+PO_ARRIVEORDER/i); assert(sql.includes("华东采购中心 · 最新输入")); assert(sql.includes("绑定参数"));
  record("复核展示真实参数化 SQL 和绑定参数");
  await p.getByRole("button", { name: "字段变化", exact: true }).click();
  await p.getByRole("button", { name: "定位", exact: true }).click();
  assert.equal(await p.locator('[role="grid"]').getAttribute("aria-activedescendant"), await cell(p, 0, 2).getAttribute("id"));
  record("字段定位返回真实活动格");
  await p.getByRole("button", { name: "关闭复核，保留草稿", exact: true }).click();
  assert.equal(await p.evaluate(() => document.activeElement?.getAttribute("role")), "grid");
  record("关闭复核恢复所属网格的键盘焦点");
  assert(await p.locator(".dbx-writeback-bar").isVisible());
  await p.locator(".dbx-writeback-bar .pri").click();
  assert((await p.locator(".dbx-writeback-review").innerText()).includes("华东采购中心 · 最新输入"));
  record("关闭后重新打开复核保留草稿");
  await fits(p, "1440×900");
  await p.screenshot({ path: resolve(output, "01-真实表页-变更复核.png") });
  await p.setViewportSize({ width: 1366, height: 768 }); await fits(p, "1366×768");
  await p.screenshot({ path: resolve(output, "02-真实表页-窄屏复核.png") });
  await p.setViewportSize({ width: 1920, height: 1080 }); await fits(p, "1920×1080");
  await p.setViewportSize({ width: 1440, height: 900 });
  await p.locator(".dbx-writeback-review footer .pri").click();
  await p.waitForFunction(() => window.__dbReview.transaction().statements === 1);
  await p.locator(".dbx-txbar").filter({ hasText: "待提交" }).waitFor();
  assert.equal((await writes(p)).length, 1); record("手动会话写回后保持待提交");
  await p.getByRole("button", { name: "事务详情", exact: true }).click();
  assert((await p.locator(".dbx-tx-detail").innerText()).includes("其他" ) || (await p.locator(".dbx-tx-detail").innerText()).includes("所有已写回"));
  await p.getByRole("button", { name: "收起详情", exact: true }).click();
  assert(await p.locator(".dbx-txbar").filter({ hasText: "待提交" }).isVisible());
  record("事务详情可收起且真实待提交状态保留");
  await p.screenshot({ path: resolve(output, "03-真实表页-写回待提交.png") });
  await p.getByRole("button", { name: "提交当前会话", exact: true }).click();
  await p.waitForFunction(() => window.__dbReview.calls.some(c => c.cmd === "db_tx" && c.action === "commit"));
  await p.waitForFunction(() => window.__dbReview.transaction().statements === 0); record("提交操作只在明确点击提交当前会话后发出");
  await p.close();

  p = await page("view=table");
  await cell(p, 0, 2).click(); await p.keyboard.press("Shift+Enter");
  await p.locator(".dbx-textedit-area").fill("第一行\n第二行 · 完整值");
  await cell(p, 1, 2).dblclick();
  assert.equal(await p.locator(".dbx-textedit-area").inputValue(), "第一行\n第二行 · 完整值");
  assert((await p.locator(".dbx-textedit-meta").innerText()).includes("第 1 行"));
  await p.getByRole("button", { name: "关闭编辑说明", exact: true }).click();
  record("完整值编辑目标固定，跨格双击不串格或丢掉未应用文本");
  await p.screenshot({ path: resolve(output, "04-真实表页-完整值编辑.png") });
  await p.getByRole("button", { name: "应用到草稿", exact: true }).click();
  assert.equal(await p.locator(".dbx-textedit").count(), 0);
  assert(await p.locator(".dbx-writeback-bar").isVisible());
  await p.locator(".dbx-writeback-bar .pri").click();
  assert((await p.locator(".dbx-review-new").innerText()).includes("第一行\n第二行"));
  assert.equal((await writes(p)).length, 0); record("完整值一次应用到草稿且换行无损"); await p.close();

  p = await page("view=table"); await cell(p, 0, 7).dblclick();
  await p.keyboard.press("Tab");
  assert.equal(await p.evaluate(() => !!document.activeElement?.closest('[role="grid"]')), false);
  await cell(p, 0, 2).click(); await p.keyboard.press("Shift+Enter");
  await cell(p, 1, 2).click(); await p.locator(".dbx-textedit-area").press("Escape");
  assert.equal(await p.locator(".dbx-gedit").inputValue(), "华东采购中心");
  await p.keyboard.press("Escape");
  assert.equal(await p.evaluate(() => document.activeElement?.getAttribute("role")), "grid");
  record("边界 Tab 离开网格；完整值取消恢复原格输入与焦点"); await p.close();

  p = await page("view=table"); await cell(p, 0, 0).click();
  const block = "不可改主键\t2026-12-04\t采购组织 B\t供应商 C\t12\t99\t待审核\t0\t越界一\t越界二";
  await paste(p, block); await p.getByRole("dialog", { name: "粘贴检查", exact: true }).waitFor();
  const content = await p.getByRole("dialog", { name: "粘贴检查", exact: true }).innerText();
  assert.match(content, /计划粘贴\s*10\s*格/); assert.match(content, /可应用\s*7\s*格/); assert.match(content, /受阻\s*3\s*格/);
  assert.equal(await p.locator(".dbx-gc.chg").count(), 0); record("主键与越界粘贴在确认前零修改且计数准确");
  await p.screenshot({ path: resolve(output, "05-真实表页-粘贴检查.png") });
  await p.getByRole("button", { name: "取消粘贴", exact: true }).click();
  await p.getByRole("dialog", { name: "粘贴检查", exact: true }).waitFor({ state: "hidden" });
  assert.equal(await p.locator(".dbx-gc.chg").count(), 0); record("取消粘贴保留全部原值");
  await paste(p, block); await p.getByRole("button", { name: "仅应用可编辑的 7 格", exact: true }).click();
  assert((await cell(p, 0, 2).innerText()).includes("采购组织 B"));
  assert((await cell(p, 0, 0).innerText()).includes("DH26111085"));
  // A valid pasted value equal to its original is applied without creating a dirty cell.
  assert.equal(await p.locator(".dbx-gc.chg").count(), 6); record("仅显式部分应用；原坐标不挪位且主键不变");
  await p.locator('[role="grid"]').focus(); await p.keyboard.press("Control+z");
  assert.equal(await p.locator(".dbx-gc.chg").count(), 0); record("一次 Ctrl+Z 撤销整次部分粘贴");
  await cell(p, 0, 4).click(); await paste(p, "abc\t99");
  const invalid = p.getByRole("dialog", { name: "粘贴检查", exact: true }); await invalid.waitFor();
  assert((await invalid.innerText()).includes("数字格式不正确"));
  assert.equal(await p.locator(".dbx-gc.chg").count(), 0);
  await p.getByRole("button", { name: "取消粘贴", exact: true }).click();
  record("非法数字粘贴先检查，取消后没有任何草稿修改");
  await cell(p, 0, 2).click(); await p.keyboard.press("Shift+ArrowDown");
  await p.getByRole("button", { name: "更多结果操作", exact: true }).click();
  await p.getByRole("button", { name: "填充选区…", exact: true }).click();
  let fill = p.getByRole("dialog", { name: "填充选区", exact: true });
  await fill.getByLabel("统一填充值", { exact: true }).fill("统一组织");
  assert.match(await fill.innerText(), /计划填充\s*2\s*格/);
  assert.equal(await p.locator(".dbx-gc.chg").count(), 0);
  await fill.getByRole("button", { name: "取消填充", exact: true }).click();
  await fill.waitFor({ state: "hidden" }); assert.equal(await p.locator(".dbx-gc.chg").count(), 0);
  await p.getByRole("button", { name: "填充选区…", exact: true }).click();
  fill = p.getByRole("dialog", { name: "填充选区", exact: true });
  await fill.getByLabel("统一填充值", { exact: true }).fill("统一组织");
  await fill.getByRole("button", { name: "填充 2 格到草稿", exact: true }).click();
  await fill.waitFor({ state: "hidden" }); assert.equal(await p.locator(".dbx-gc.chg").count(), 2);
  await p.locator('[role="grid"]').focus(); await p.keyboard.press("Control+z");
  assert.equal(await p.locator(".dbx-gc.chg").count(), 0); assert.equal((await writes(p)).length, 0);
  record("填充选区先输入完整值、取消零修改、确认后一次撤销且不落库"); await p.close();

  p = await page("query=editable");
  assert(await p.locator(".dbx-scope").isVisible()); assert(await p.locator(".dbx-session-trigger span").isVisible());
  record("SQL 执行范围与会话方式可见");
  await p.getByRole("button", { name: "SQL 工作区布局", exact: true }).click();
  await p.getByRole("menuitem", { name: "专注结果", exact: true }).click();
  assert.equal(await p.locator(".dbx-editor").isVisible(), false);
  await p.getByRole("button", { name: "SQL 工作区布局", exact: true }).click();
  await p.getByRole("menuitem", { name: "专注编辑器", exact: true }).click();
  assert(await p.locator(".dbx-editor").isVisible());
  await p.getByRole("button", { name: "SQL 工作区布局", exact: true }).click();
  await p.getByRole("menuitem", { name: "还原布局", exact: true }).click();
  assert(await p.locator('[role="grid"]').isVisible());
  record("布局菜单切换编辑、分屏、结果并保留同一工作区");
  const editor = p.locator(".dbx-editor textarea.inputarea");
  await editor.focus(); await p.keyboard.press("Control+End"); await p.keyboard.insertText("\n-- 保留当前草稿");
  await p.waitForFunction(() => window.__dbReview.snapshot().tabs.find(t => t.id === "review-sql").sql.includes("保留当前草稿"));
  const draftSql = await p.evaluate(() => window.__dbReview.snapshot().tabs.find(t => t.id === "review-sql").sql);
  await p.getByRole("button", { name: "更多数据库操作", exact: true }).click();
  await p.getByRole("menuitem", { name: "执行历史", exact: true }).click();
  const historySql = await p.getByTitle("插入光标位置，不执行", { exact: true }).first().locator("code").innerText();
  await p.getByTitle("插入光标位置，不执行", { exact: true }).first().click();
  await p.waitForFunction(() => {
    const text = window.__dbReview.snapshot().tabs.find(t => t.id === "review-sql").sql;
    return text.includes("保留当前草稿") && text.split("SELECT *").length === 3;
  });
  await editor.focus(); await p.keyboard.press("Control+z");
  await p.waitForFunction(draft => window.__dbReview.snapshot().tabs.find(t => t.id === "review-sql").sql === draft, draftSql);
  await p.getByRole("button", { name: "替换全文", exact: true }).first().click();
  await p.waitForFunction(history => window.__dbReview.snapshot().tabs.find(t => t.id === "review-sql").sql === history, historySql);
  await editor.focus(); await p.keyboard.press("Control+z");
  await p.waitForFunction(() => window.__dbReview.snapshot().tabs.find(t => t.id === "review-sql").sql.includes("保留当前草稿"));
  await p.getByRole("button", { name: "关闭历史", exact: true }).click();
  assert.equal((await writes(p)).length, 0);
  record("历史默认插入保留当前草稿；替换全文显式操作且两者均可一次撤销");
  await p.screenshot({ path: resolve(output, "06-真实SQL-工作区.png") });
  await edit(p, "SQL 最新输入"); await review(p);
  assert((await p.locator(".dbx-writeback-review").innerText()).includes("SQL 最新输入"));
  assert.equal((await writes(p)).length, 0); record("SQL 结果 Ctrl+S 与表页一致先复核");
  await p.locator(".dbx-writeback-review footer .pri").click();
  await p.waitForFunction(() => window.__dbReview.calls.some(c => /^update\s/i.test(c.sql ?? "")));
  const sqlSlot = (await writes(p)).at(-1).slot;
  assert.equal(await p.evaluate(slot => window.__dbReview.transaction(slot).statements, sqlSlot), 1);
  await p.locator(".dbx-writeback-review").waitFor({ state: "hidden" });
  record("SQL 结果写回保留手动事务边界，成功后收起空复核"); await p.close();

  p = await page("view=table&commit=auto"); await edit(p, "自动提交校验"); await review(p);
  assert((await p.locator(".dbx-writeback-review footer").innerText()).includes("自动提交"));
  await p.locator(".dbx-writeback-review footer .pri").click();
  await p.waitForFunction(() => window.__dbReview.calls.some(c => /^update\s/i.test(c.sql ?? "")));
  assert.equal(await p.evaluate(() => window.__dbReview.transaction().statements), 0);
  record("自动提交模式明确说明且不显示虚假的待提交事务"); await p.close();

  p = await page("query=editable&failWrite=1"); await edit(p, "失败草稿"); await review(p);
  await p.locator(".dbx-writeback-review footer .pri").click();
  await p.locator(".dbx-write-error").waitFor();
  assert((await p.locator(".dbx-writeback-review").innerText()).includes("失败草稿"));
  await p.locator(".dbx-write-error summary").click();
  assert(await p.locator(".dbx-write-error summary").isVisible());
  assert.equal(await p.locator(".dbx-writeback-review footer .pri").isDisabled(), false);
  record("写回失败原位呈现、可收起详情、保留草稿且可重试"); await p.close();

  for (const failure of ["failWrite", "conflict"]) {
    p = await page("view=table&" + failure + "=1"); await edit(p, "表页失败草稿"); await review(p);
    await p.locator(".dbx-writeback-review footer .pri").click();
    const message = p.locator(".dbx-write-error");
    await message.waitFor();
    await p.locator(".dbx-writeback-review footer .pri:enabled").waitFor();
    assert((await message.innerText()).includes(failure === "conflict" ? "原值校验未通过" : "写回失败"));
    assert((await p.locator(".dbx-writeback-review").innerText()).includes("表页失败草稿"));
    assert.equal(await p.locator(".dbx-writeback-review footer .pri").isDisabled(), false);
    assert.equal(await p.evaluate(() => window.__dbReview.transaction().statements), 0);
    assert.equal(await p.locator(".toast").filter({ hasText: /写回失败|原值校验未通过/ }).count(), 0);
    if (failure === "conflict") {
      assert((await message.innerText()).includes("数据库当前值"));
      await p.screenshot({ path: resolve(output, "08-真实表页-写回冲突.png") });
    }
    await message.locator("summary").click();
    assert.equal(await message.getAttribute("open"), null);
    await p.getByRole("button", { name: "关闭复核，保留草稿", exact: true }).click();
    await p.locator('[role="grid"]').focus(); await review(p);
    assert((await p.locator(".dbx-writeback-review").innerText()).includes("表页失败草稿"));
    assert.equal(await message.getAttribute("open"), null);
    record("表页" + (failure === "conflict" ? "原值冲突" : "普通失败") + "仅原位提示、可收起、重新复核保留草稿且未产生事务");
    await p.close();
  }

  for (const density of ["compact", "standard", "comfortable"]) {
    p = await page("view=table&theme=dark&density=" + density, { width: 1366, height: 768 });
    await edit(p, "深色密度 " + density); await review(p); await fits(p, "深色 " + density);
    if (density === "standard") await p.screenshot({ path: resolve(output, "07-真实表页-深色窄屏.png") });
    await p.close();
  }
  for (const view of ["table", "sql"]) for (const theme of ["light", "dark"]) for (const appearance of ["classic", "glass"]) {
    p = await page((view === "table" ? "view=table" : "query=editable") + "&theme=" + theme + "&appearance=" + appearance);
    const label = view + " / " + theme + " / " + appearance;
    await cell(p, 0, 2).click(); await p.keyboard.press("Shift+Enter");
    await p.locator(".dbx-textedit-area").fill("尚未应用的输入");
    const pending = await p.evaluate(async id => (await import("/src/lib/dbDirtyEdits.ts")).pendingForTab(id), "review-" + view);
    assert(pending > 0, label + " pending full-value text must guard navigation and close");
    if (view === "table") {
      await p.getByRole("tab", { name: "结构", exact: true }).click();
      const guard = p.getByRole("dialog", { name: "数据库确认", exact: true }); await guard.waitFor();
      assert((await guard.innerText()).includes("有未写回的改动"));
      await guard.getByRole("button", { name: "取消", exact: true }).click();
      assert.equal(await p.locator(".dbx-textedit-area").inputValue(), "尚未应用的输入");
    }
    await p.locator(".dbx-textedit-area").press("Escape"); await p.keyboard.press("Escape");
    await edit(p, "已复核版本"); await review(p);
    await cell(p, 0, 2).click(); await p.keyboard.press("Shift+Enter");
    await p.locator(".dbx-textedit-area").fill("复核后新输入");
    await p.locator(".dbx-writeback-review footer .pri").click();
    assert.equal((await writes(p)).length, 0, label + " stale plan must not write");
    assert((await p.locator(".dbx-writeback-review").innerText()).includes("输入已同步到复核，请核对后再次点击写回"));
    assert.equal(await p.locator(".dbx-textedit-area").count(), 0);
    if (appearance === "glass" && theme === "dark") await p.screenshot({ path: resolve(output, "09-审查修复-" + view + ".png") });
    await p.locator(".dbx-writeback-review footer .pri").click();
    await p.waitForFunction(() => window.__dbReview.calls.some(c => c.cmd === "db_exec_bound" && /^update/i.test(c.sql)));
    const latestWrites = await writes(p); assert.equal(latestWrites.length, 1);
    assert(latestWrites[0].params.includes("复核后新输入"));
    record(label + " 未应用输入受守卫保护；写回前同步计划并再次确认"); await p.close();
  }
  assert.deepEqual(errors, []); record("浏览器无未处理脚本异常");
} catch (error) {
  errors.push(error.stack ?? String(error));
  for (const context of browser.contexts()) for (const p of context.pages()) await p.screenshot({ path: resolve(output, "失败现场.png") }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
  await writeFile(resolve(output, "verification.json"), JSON.stringify({ checks, errors }, null, 2));
  console.log(JSON.stringify({ checks, errors }, null, 2));
}
