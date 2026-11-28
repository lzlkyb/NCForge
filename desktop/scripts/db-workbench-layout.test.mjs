// Run against vite:dev. The review entry uses production components/CSS with mocked Oracle IPC.
/* global document, getComputedStyle */
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright";

const origin = process.env.GLASS_PREVIEW_URL || "http://127.0.0.1:1435";
const preview = new URL("/db-workbench-review.html", origin);

test("SQL command anchors and actual splitter geometry stay stable across density profiles", async () => {
  const browser = await chromium.launch({ headless: true, channel: "msedge" });
  try {
    for (const [width, height, density, splitterHeight] of [
      [560, 640, "compact", 12], [1024, 540, "standard", 16], [1380, 820, "comfortable", 16],
    ]) {
      const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(new URL(`?density=${density}`, preview).href);
      if (width === 560) {
        await page.getByRole("toolbar", { name: "SQL 工具栏" }).waitFor();
        const closeSidebar = page.getByRole("button", { name: "关闭资源侧栏", exact: true });
        if (await closeSidebar.isVisible()) await closeSidebar.click();
      }
      const grid = page.getByRole("grid");
      await grid.getByText("DH26111085", { exact: true }).waitFor();
      const anchors = () => page.evaluate(() => [".dbx-execution-aux", ".dbx-execution-bar .dbx-context"].map(selector => {
        const { x, y, width } = document.querySelector(selector).getBoundingClientRect();
        return [x, y, width].map(Math.round);
      }));
      const idle = await anchors();
      await page.locator(".dbx-run-action").click();
      const stop = page.getByRole("button", { name: "停止", exact: true });
      await stop.waitFor();
      assert.deepEqual(await anchors(), idle, `${density} execution pins command and connection positions`);
      await stop.waitFor({ state: "hidden" });
      assert.deepEqual(await anchors(), idle, `${density} completed query pins command positions`);
      const separator = page.getByRole("separator", { name: "调整结果区高度" });
      assert.equal(Math.round((await separator.boundingBox()).height), splitterHeight);
      await separator.focus();
      await page.keyboard.press("End");
      await page.waitForFunction(() => {
        const e = document.querySelector(".dbx-splitbar");
        return e.getAttribute("aria-valuenow") === e.getAttribute("aria-valuemax");
      });
      const editor = page.locator(".dbx-editor");
      assert.ok((await editor.boundingBox()).height >= 139, `${density} retains the minimum editable viewport`);
      await page.keyboard.press("Home");
      const beforeDrag = Number(await separator.getAttribute("aria-valuenow"));
      const box = await separator.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 24, { steps: 6 });
      await page.mouse.up();
      assert.ok(Number(await separator.getAttribute("aria-valuenow")) > beforeDrag);
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test("table data reserves one import action and keeps the grid header continuous", async () => {
  const browser = await chromium.launch({ headless: true, channel: "msedge" });
  try {
    const page = await browser.newPage({ viewport: { width: 1380, height: 820 }, reducedMotion: "reduce" });
    for (const theme of ["light", "dark"]) {
      await page.goto(new URL(`?view=table&theme=${theme}`, preview).href);
      const grid = page.getByRole("grid");
      await grid.getByText("DH26111085", { exact: true }).waitFor();
      const header = grid.locator(".dbx-ghead");
      assert.equal(Math.round((await header.boundingBox()).width), await grid.evaluate(el => el.clientWidth));
      const colors = await grid.evaluate(el => [
        getComputedStyle(el.querySelector(".dbx-gh.rn")).backgroundColor,
        getComputedStyle(el.querySelector(".dbx-gc:not(.rn)")).backgroundColor,
      ]);
      assert.notEqual(...colors);
      const importButton = page.getByRole("button", { name: "导入", exact: true });
      assert.equal(await importButton.count(), 1);
      assert.ok(await page.locator(".dbx-table-filter-header").getByRole("button", { name: "导入", exact: true }).isEnabled());
      const cell = grid.getByText("华东采购中心", { exact: true }).first();
      await cell.click();
      await page.keyboard.press("Shift+ArrowDown");
      assert.equal(await grid.locator(".dbx-gc[data-cell]").count(), 2);
      await page.getByRole("tab", { name: "结构", exact: true }).click();
      assert.equal(await page.locator(".dbx-obj-actions").getByRole("button", { name: "导入", exact: true }).count(), 1);
    }
  } finally {
    await browser.close();
  }
});
