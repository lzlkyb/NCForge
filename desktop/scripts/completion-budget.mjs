#!/usr/bin/env node
/**
 * 补全四段耗时表（同步 / LSP / 转换 / 渲染）。
 *
 * 不进 CI：延迟随文件大小、工程规模、机器状态变化，卡绝对阈值只会逼人调阈值。
 * 这里只回答一个可行动的问题——四段里谁最大，下一刀切哪一层。
 *
 * 采集（dev 构建已内置，生产构建要显式置 flag）：
 *   1) npm run vite:dev
 *   2) 打开目标 Java 文件，在补全触发位置连续敲字 / 反复 Ctrl+Space 二十次以上
 *   3) DevTools 控制台执行：
 *        copy(JSON.stringify(window.__ncCompletion.snapshot()))
 *      粘到 desktop/completion-perf.json
 *   4) node scripts/completion-budget.mjs --from=completion-perf.json
 *
 * 无参运行只打印空表与采集步骤，退出码 0。
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { SERIAL, evaluate, formatTable, normalize } from "./lib/completion-budget.mjs";

const argv = process.argv.slice(2);
const fromArg = argv.find((a) => a.startsWith("--from="));
const from = fromArg ? fromArg.slice("--from=".length) : null;

if (!from) {
  console.log("补全分段耗时表（docs/三处性能瓶颈-归因与方案-2026-11-28.md §1.1）\n");
  console.log(formatTable(evaluate({}).rows));
  console.log("\n没有样本。采集方法：");
  console.log("  1) npm run vite:dev");
  console.log("  2) 打开大文件，在补全位置连续敲字 / Ctrl+Space 二十次以上");
  console.log("  3) DevTools 控制台：copy(JSON.stringify(window.__ncCompletion.snapshot()))");
  console.log("  4) 粘到 completion-perf.json 后：node scripts/completion-budget.mjs --from=completion-perf.json");
  process.exit(0);
}

const path = resolve(process.cwd(), from);
if (!existsSync(path)) {
  console.error(`❌ 找不到样本文件：${path}`);
  process.exit(1);
}

let data;
try {
  data = JSON.parse(readFileSync(path, "utf8"));
} catch (error) {
  console.error(`❌ 样本不是合法 JSON：${String(error)}`);
  process.exit(1);
}

const { summary } = normalize(data);
const { rows, dominant, serialP50, unmeasured } = evaluate(summary);

console.log(`样本：${path}\n`);
console.log(formatTable(rows));
console.log("");
if (!serialP50) {
  console.log("⚠️ 串行四段一段都没采到：确认 dev 构建、确认补全真的触发过（`window.__ncCompletion.snapshot().enabled` 应为 true）。");
} else {
  console.log(`串行 p50 合计 ${serialP50} ms（四段 p50 相加，非同一请求的分位，只用于看占比）。`);
  if (dominant) console.log(`👉 主要成本在 **${rows.find((r) => r.seg === dominant).label}**，占比 ${rows.find((r) => r.seg === dominant).share}。`);
  if (unmeasured.length) console.log(`未采到：${unmeasured.filter((s) => SERIAL.includes(s)).join(" / ")}（渲染段需要窗口可见，最小化时不会结算）。`);
}
