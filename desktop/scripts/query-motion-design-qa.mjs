import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
/* global document, Event, getComputedStyle, requestAnimationFrame, window */

const output = resolve("../docs/数据库查询等待动效设计稿-2026-12-07");
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: "msedge", headless: true });
const checks = [], errors = [];
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
page.on("pageerror", error => errors.push(error.message));
const record = name => { checks.push(name); console.log("PASS", name); };
const scene = name => page.getByRole("navigation", { name: "等待状态场景" }).getByRole("button", { name, exact: true }).click();
let workbench;
const rootScene = () => page.locator(".qmp-review").getAttribute("data-scene");
async function capture(name) {
  await page.evaluate(async () => { await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
  await page.screenshot({ path: resolve(output, name) });
}
try {
  await page.goto("http://127.0.0.1:1437/design/db-query-motion.html", { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.locator('.qmp-review[data-ready="true"]').waitFor({ timeout: 90000 });
  workbench = page.frames().find(frame => frame.url().includes("db-query-motion-host.html"));
  assert(workbench);
  await workbench.locator(".qmp-weave").waitFor();
  await page.waitForTimeout(1200);
  assert.equal(await workbench.locator('[role="gridcell"]').first().isVisible(), false);
  assert(await workbench.getByRole("heading", { name: "正在查询", exact: true }).isVisible());
  const motionSamples = await workbench.locator(".qmp-weave").evaluate(el => {
    const animations = el.getAnimations({ subtree: true });
    const previous = animations.map(animation => ({ animation, time: animation.currentTime, state: animation.playState }));
    const sample = time => {
      for (const animation of animations) { animation.pause(); animation.currentTime = time; }
      return { packet: getComputedStyle(el.querySelector(".qmp-weave-in")).strokeDashoffset, cells: Number(getComputedStyle(el.querySelector(".qmp-weave-data")).opacity) };
    };
    const early = sample(1050), landed = sample(1960);
    for (const { animation, time, state } of previous) {
      animation.currentTime = time;
      if (state === "finished") animation.finish(); else if (state === "running") animation.play();
    }
    return { early, landed };
  });
  assert.notEqual(motionSamples.early.packet, motionSamples.landed.packet);
  assert(motionSamples.landed.cells > motionSamples.early.cells);
  record("数据短线沿路径运动后表格行提亮，汇聚具有对应落位");
  await capture("经典浅色-首次查询.png"); record("首次查询使用中央汇聚动画，真实结果隐藏且不可交互");

  await page.getByRole("button", { name: "模拟返回结果", exact: true }).click();
  assert.equal(await rootScene(), "success");
  assert(await workbench.locator('[role="gridcell"]').first().isVisible());
  assert((await workbench.locator(".qmp-inline").innerText()).includes("查询完成 · 28 行"));
  assert.equal(await workbench.locator(".dbx-result-panes").evaluate(el => getComputedStyle(el).animationName), "qmp-result-reveal");
  assert.equal(await workbench.locator(".qmp-completion-mark path").evaluate(el => getComputedStyle(el).animationIterationCount), "1");
  record("首次结果立即可用且轻微显现，完成勾选只播放一次");
  await capture("经典浅色-查询完成.png"); record("模拟返回立即显示实际表格和完成摘要");

  await workbench.getByRole("button", { name: "执行", exact: true }).click();
  assert.equal(await rootScene(), "refresh");
  assert(await workbench.locator('[role="gridcell"]').first().isVisible());
  assert(await workbench.locator(".qmp-edge-track[data-active]").count());
  assert.equal(await workbench.locator(".dbx-result-panes").evaluate(el => getComputedStyle(el).animationName), "none");
  assert.equal(await workbench.locator(".qmp-edge-track").evaluate(el => getComputedStyle(el).height), "3px");
  await page.getByRole("button", { name: "模拟返回结果", exact: true }).click();
  assert.equal(await workbench.locator(".dbx-result-panes").evaluate(el => getComputedStyle(el).animationName), "none");
  await workbench.getByRole("button", { name: "执行", exact: true }).click();
  record("刷新轨道更醒目，旧网格在刷新和完成时都不重播入场");
  assert((await workbench.locator(".qmp-result-age").innerText()).startsWith("上次结果"));
  await page.getByRole("button", { name: "柔光玻璃", exact: true }).click();
  await page.getByRole("button", { name: "浅色", exact: true }).click();
  await page.waitForTimeout(400);
  assert((await workbench.locator(".qmp-native-run").boundingBox()).width >= 84);
  assert((await workbench.locator(".qmp-native-stop").boundingBox()).width >= 76);
  const age = await workbench.locator(".qmp-result-age").boundingBox();
  const footer = await workbench.locator(".dbx-result-footer").boundingBox();
  assert(age && footer && age.x >= footer.x && age.x + age.width <= footer.x + footer.width + 1);
  assert.equal(await workbench.locator("[data-qmp-original-cost]").isVisible(), false);
  record("执行与停止按钮宽度稳定，旧结果时间不溢出且不重复显示耗时");
  await capture("玻璃深色-刷新结果.png"); record("正式布局执行入口可触发刷新，旧数据保持可读");

  await workbench.getByRole("button", { name: "停止", exact: true }).click();
  assert.equal(await rootScene(), "cancelling");
  assert((await workbench.locator(".qmp-inline").innerText()).includes("停止确认中"));
  assert.equal(await workbench.locator(".qmp-edge-track>i").evaluate(el => getComputedStyle(el).animationName), "none");
  await page.waitForTimeout(600); assert.equal(await rootScene(), "cancelling");
  await capture("玻璃深色-停止确认.png");
  await page.getByRole("button", { name: "模拟确认停止", exact: true }).click();
  assert.equal(await rootScene(), "cancelled");
  assert(!(await workbench.locator(".qmp-inline").innerText()).includes("查询完成")); record("停止请求与确认分开，停止结果不误报成功");

  await scene("长时间等待");
  await workbench.getByRole("button", { name: "本次查询详情", exact: true }).click();
  assert(await page.getByRole("complementary", { name: "本次查询详情" }).isVisible());
  const detailBackground = await page.locator(".qmp-details").evaluate(el => getComputedStyle(el).backgroundColor);
  assert.notEqual(detailBackground, "rgba(0, 0, 0, 0)");
  assert.notEqual(detailBackground, "transparent");
  record("查询详情有独立实底，正文不与背后编辑器混叠");
  assert((await workbench.locator(".qmp-inline .qmp-elapsed").innerText()).match(/1[2-9] 秒/));
  await capture("玻璃深色-长等待详情.png");
  await page.keyboard.press("Escape");
  assert.equal(await page.getByRole("complementary", { name: "本次查询详情" }).count(), 0);
  assert.equal(await workbench.evaluate(() => document.activeElement?.getAttribute("aria-label")), "本次查询详情");
  record("长等待有真实语义说明，详情可关闭并恢复触发点焦点");

  await page.getByRole("checkbox", { name: "减弱动效", exact: true }).check();
  assert.equal(await rootScene(), "long");
  assert.equal(await workbench.locator(".qmp-edge-track>i").evaluate(el => getComputedStyle(el).animationName), "none");
  await page.getByRole("checkbox", { name: "减弱动效", exact: true }).uncheck();
  assert.notEqual(await workbench.locator(".qmp-edge-track>i").evaluate(el => getComputedStyle(el).animationName), "none");
  record("减弱动效可开关，只改变运动，不取消查询");
  await page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, value: true }); document.dispatchEvent(new Event("visibilitychange")); });
  assert.equal(await workbench.locator(".qmp-edge-track>i").evaluate(el => getComputedStyle(el).animationPlayState), "paused");
  await page.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event("visibilitychange")); });
  assert.equal(await workbench.locator(".qmp-edge-track>i").evaluate(el => getComputedStyle(el).animationPlayState), "running");
  record("预览进入后台暂停循环，恢复可见后继续播放");

  await scene("脚本执行");
  assert.equal(await workbench.locator('.qmp-script li[data-step="active"]').count(), 1);
  assert.equal(await workbench.locator('.qmp-script li[data-step="queued"]').count(), 2);
  await capture("玻璃深色-脚本执行.png"); record("脚本计数与排队分开，仅当前项运行");
  await scene("失败"); assert(await workbench.locator(".qmp-context-note").isVisible());
  assert(await workbench.locator('[role="gridcell"]').first().isVisible());
  await capture("玻璃深色-查询失败.png");
  await workbench.getByRole("button", { name: "重试", exact: true }).click(); assert.equal(await rootScene(), "refresh");
  await scene("零行"); assert(await workbench.getByRole("heading", { name: "查询完成，没有匹配记录" }).isVisible());
  await capture("玻璃深色-零行结果.png"); record("失败保留旧数据且可重试，零行呈现正常完成");

  await page.getByRole("button", { name: "播放完整流程", exact: true }).click();
  await page.waitForTimeout(300); await workbench.getByRole("button", { name: "停止", exact: true }).click();
  await page.getByRole("button", { name: "模拟确认停止", exact: true }).click();
  await page.waitForTimeout(4400); assert.equal(await rootScene(), "cancelled");
  record("播放流程中停止后，晚到完成计时器不能覆盖停止结果");

  await scene("刷新结果");
  for (const appearance of ["classic", "glass"]) for (const theme of ["light", "dark"]) for (const density of ["compact", "standard", "comfortable"]) {
    await page.getByRole("button", { name: appearance === "classic" ? "经典" : "柔光玻璃", exact: true }).click();
    const current = await workbench.evaluate(() => document.documentElement.classList.contains("dark"));
    if (current !== (theme === "dark")) await page.getByRole("button", { name: current ? "深色" : "浅色", exact: true }).click();
    await page.getByRole("combobox", { name: "界面密度" }).selectOption(density);
    await page.waitForTimeout(250);
    const actual = await workbench.evaluate(() => ({ appearance: document.documentElement.dataset.uiStyle, density: document.documentElement.dataset.uiDensity, dark: document.documentElement.classList.contains("dark") }));
    assert.deepEqual(actual, { appearance, density, dark: theme === "dark" });
    const status = await workbench.locator(".qmp-inline").boundingBox();
    const size = await workbench.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
    assert(status && status.x >= 0 && status.x + status.width <= size.width + 1, "状态不能超出窗口");
    assert(await workbench.locator('[role="gridcell"]').first().isVisible());
    if (density === "standard") await capture(`${appearance}-${theme}-边缘轨道.png`);
    record(`${appearance}/${theme}/${density} 状态、轨道与实际网格适配`);
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await scene("首次查询");
  assert(await page.getByRole("checkbox", { name: "减弱动效", exact: true }).isDisabled());
  assert.equal(await workbench.locator(".qmp-weave-in").first().evaluate(el => getComputedStyle(el).animationName), "none");
  await capture("系统减少动态效果.png"); record("系统减少动态效果优先，仍保留状态与停止能力");
  await page.getByRole("button", { name: "模拟返回结果", exact: true }).click();
  assert.equal(await workbench.locator(".qmp-completion-mark path").evaluate(el => getComputedStyle(el).animationName), "none");
  assert.equal(await workbench.locator(".dbx-result-panes").evaluate(el => getComputedStyle(el).animationName), "none");
  record("减少动态效果也覆盖完成勾选和新结果显现");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.setViewportSize({ width: 1280, height: 720 });
  await scene("首次查询"); await page.waitForTimeout(1200);
  await capture("1280x720-首次查询.png");
  const heading = await workbench.getByRole("heading", { name: "正在查询", exact: true }).boundingBox();
  const viewHeight = await workbench.evaluate(() => window.innerHeight);
  assert(heading && heading.y >= 0 && heading.y + heading.height <= viewHeight);
  const queryAction = await workbench.getByRole("button", { name: "查看本次查询", exact: true }).boundingBox();
  const stage = await workbench.locator(".qmp-stage").boundingBox();
  assert(queryAction && stage && queryAction.y >= stage.y && queryAction.y + queryAction.height <= stage.y + stage.height);
  const note = workbench.locator(".qmp-stage-note");
  if (await note.isVisible()) assert((await note.boundingBox()).y >= queryAction.y + queryAction.height + 8);
  record("1280×720 布局与中央反馈可见");
  assert.equal(await workbench.evaluate(() => window.__dbReview.calls.some(call => /^(update|delete|insert)\s/i.test(call.sql ?? ""))), false);
  assert.deepEqual(errors, []); record("无页面运行错误，模拟过程中未发出 DML");
} finally {
  await writeFile(resolve(output, "report.json"), JSON.stringify({ checks, errors }, null, 2));
  await browser.close();
}
