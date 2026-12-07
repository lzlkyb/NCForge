import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
/* global window, document, getComputedStyle */
const output = resolve("../docs/数据库查询等待动效正式接入-2026-12-07");
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: "msedge", headless: true });
const checks = [], errors = [];
const record = name => { checks.push(name); console.log("PASS", name); };
let p;
const status = () => p.locator(".dbx-query-status:visible").first();
const grid = () => p.locator('[role="grid"]:visible').first();
async function complete(outcome = "success") { await p.evaluate(outcome => window.__dbReview.query.complete(outcome), outcome); }
async function open(view, appearance = "classic", theme = "light", density = "standard", small = false) {
  p = await browser.newPage({ viewport: small ? { width: 1060, height: 700 } : { width: 1440, height: 940 } });
  p.on("pageerror", error => errors.push(error.message));
  await p.goto(`http://127.0.0.1:1437/design/db-operations.html?view=${view}&appearance=${appearance}&theme=${theme}&density=${density}&queryHold=1`, { waitUntil: "domcontentloaded", timeout: 90000 });
  await p.locator(".dbq-weave:visible").waitFor({ timeout: 90000 });
}
async function refresh(view) {
  await (view === "table" ? p.getByRole("button", { name: "查询整表", exact: true }) : p.locator(".dbx-run-action")).click();
  await p.locator(".dbq-track[data-running]:visible").waitFor();
}
async function capture(name) { await p.screenshot({ path: resolve(output, `${name}.png`) }); }
try {
  for (const [appearance, theme, density, small] of [["classic","light","standard",false],["classic","dark","compact",true],["glass","light","comfortable",false],["glass","dark","standard",true]]) {
    await open("sql", appearance, theme, density, small);
    assert.equal(await grid().count(), 0);
    const waiting = await p.locator(".dbq-wait:visible").evaluate(el => ({ scroll: el.scrollHeight, height: el.clientHeight, text: el.textContent }));
    assert(waiting.text.includes("正在执行查询"));
    assert(waiting.scroll <= waiting.height + 2, "等待内容溢出结果区");
    const motion = await p.locator(".dbq-weave-in").first().evaluate(el => getComputedStyle(el).animationName);
    assert.equal(motion, "dbq-data-arrive");
    await capture(`${appearance}-${theme}-${density}-首次查询`);
    record(`${appearance}/${theme}/${density}: 正式SQL首次查询及小窗口可用`);
    await complete(); await grid().waitFor();
    assert((await status().innerText()).includes("执行完成"));
    await p.waitForTimeout(500);
    assert.equal(await p.locator("[data-dbq-reveal]").count(), 0);
    const before = await grid().boundingBox();
    await grid().evaluate(el => { window.__motionGrid = el; });
    await refresh("sql");
    assert.equal(await p.locator(".dbq-weave:visible").count(), 0);
    assert((await status().innerText()).includes("上次结果"));
    assert(await grid().evaluate(el => el === window.__motionGrid));
    const during = await grid().boundingBox();
    assert.equal(during.y, before.y);
    assert.equal(during.height, before.height);
    assert.equal(await grid().evaluate(el => getComputedStyle(el).opacity), "1");
    await capture(`${appearance}-${theme}-${density}-刷新`);
    record(`${appearance}/${theme}: 刷新轨道运行，旧网格不重建、不位移、不变暗`);
    await p.locator(".dbx-result-head").getByRole("button", { name: "本次查询详情", exact: true }).click();
    const details = p.getByRole("dialog", { name: "本次查询详情", exact: true });
    await details.waitFor();
    assert.equal(await details.getAttribute("aria-modal"), null);
    if (appearance === "classic" && theme === "light") await capture("查询详情");
    await details.getByRole("checkbox", { name: "减弱动态效果" }).check();
    assert.equal(await p.locator(".dbq-track[data-running]>i").evaluate(el => getComputedStyle(el).animationName), "none");
    await details.getByRole("checkbox", { name: "减弱动态效果" }).uncheck();
    await p.keyboard.press("Escape"); await details.waitFor({ state: "hidden" });
    assert.equal(await p.evaluate(() => document.activeElement?.getAttribute("aria-label")), "本次查询详情");
    assert(await p.locator(".dbq-track[data-running]").count());
    await p.locator(".dbx-stop-action").click();
    await p.waitForFunction(() => document.querySelector('.dbx-query-status[data-state="cancelling"]'));
    assert.equal(await p.locator(".dbq-track[data-running]").count(), 0);
    assert(!(await status().innerText()).includes("执行已停止"));
    await capture(`${appearance}-${theme}-停止确认`);
    await complete("actual-success");
    await p.waitForFunction(() => document.querySelector('.dbx-query-status[data-state="success"]'));
    record(`${appearance}/${theme}: 详情可关闭且焦点恢复，减弱动效生效，停止后实际成功不误报已停止`);
    await p.close();
  }
  for (const appearance of ["classic", "glass"]) {
    await open("table", appearance, appearance === "glass" ? "dark" : "light");
    await capture(`${appearance}-表数据首次查询`);
    await complete(); await grid().waitFor();
    await p.waitForTimeout(500);
    const before = await grid().boundingBox();
    await grid().evaluate(el => { window.__motionGrid = el; });
    await refresh("table");
    assert(await grid().evaluate(el => el === window.__motionGrid));
    assert.equal((await grid().boundingBox()).y, before.y);
    await capture(`${appearance}-表数据刷新`);
    await complete("failed");
    await p.locator(".dbx-err:visible").waitFor();
    await capture(`${appearance}-表数据查询失败`);
    assert(await grid().evaluate(el => el === window.__motionGrid));
    assert((await status().innerText()).includes("执行失败"));
    await p.locator(".dbx-err").getByRole("button", { name: "重试", exact: true }).click();
    await p.locator(".dbq-track[data-running]").waitFor();
    await status().getByRole("button", { name: "停止", exact: true }).click();
    await p.waitForFunction(() => document.querySelector('.dbx-query-status[data-state="cancelling"]'));
    await complete("cancelled");
    await p.waitForFunction(() => document.querySelector('.dbx-query-status[data-state="cancelled"]'));
    assert.equal(await p.locator(".dbx-err:visible").count(), 0);
    assert(await grid().evaluate(el => el === window.__motionGrid));
    record(`${appearance}: 表数据刷新失败及确认取消均保留原网格，重试可用`);
    await p.close();
  }
  await open("sql");
  await p.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await p.locator(".dbq-weave-in").first().evaluate(el => getComputedStyle(el).animationName), "none");
  await p.locator(".dbx-result-head").getByRole("button", { name: "本次查询详情", exact: true }).click();
  assert(await p.getByRole("checkbox", { name: /减弱动态效果/ }).isDisabled());
  await p.keyboard.press("Escape");
  await p.emulateMedia({ reducedMotion: "no-preference" });
  await p.evaluate(() => { document.documentElement.dataset.appHidden = "true"; });
  assert.equal(await p.locator(".dbq-weave-in").first().evaluate(el => getComputedStyle(el).animationPlayState), "paused");
  record("系统减少动态效果、后台暂停有静态反馈");
  await p.close();
  assert.deepEqual(errors, []);
  record("正式组件场景无浏览器未处理错误");
} finally {
  await writeFile(resolve(output, "report.json"), JSON.stringify({ checks, errors }, null, 2));
  await browser.close();
}
