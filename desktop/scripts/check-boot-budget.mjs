#!/usr/bin/env node
/**
 * 启动耗时门槛（同机滚动基线）。
 *
 * 判据：**每种启动形态最近 10 次的首帧中位数，不能比该形态的基线慢 20% 以上。**
 *
 * 🔴 为什么不做绝对阈值：CI 机器与开发机的 CPU、磁盘、杀软差异能把同一份代码跑出
 * 两倍差距。跨机红线必然演变成「本地绿、CI 红」或反向的集体麻木——两种都比没有门禁更糟。
 * 这里的基线是**这台机器自己**的历史，只回答「我这台最近是不是变慢了」。
 *
 * 🔴 为什么要按形态分组（2026-11-22）：`tauri dev` 的首帧要多等一次 vite 的 HTML
 * transform（实测 8.2s），内嵌 dist 的安装版只读本地资源（实测 1.7~2.2s），两者差
 * 4 倍。混在一个中位数里，基线会随「最近跑没跑 dev」在 2s 与 9s 之间跳：跑完 dev
 * 就再也不红，只跑安装版就天天红。分组后各比各的，才谈得上「变慢了」。
 *
 * 🔴 为什么数据不够就跳过而不是红：新机器、刚清过配置、CI 环境都没有历史。
 * 把「没数据」判成失败，这个门禁第二天就会被 `|| true` 掉。
 *
 * 🔴 为什么基线文件不入库（`.gitignore` 已忽略）：它记的是**这台机器**的历史，
 * 换台机器就是另一套数字，提交上去只会变成别人的假红或假绿。第一次在该机器上
 * 校验前跑一次 `npm run boot:update`；文件缺失时本脚本跳过，不判失败。
 *
 * 指纹（`machine`）是第二道保险：哪怕有人把基线从备份/同步盘拷过来，只要主机名
 * 不同就只提示、不判红。
 *
 * 数据来源：应用启动时 `boot_timing::append_history_once` 写的 `boot-history.jsonl`
 * （release 构建没有控制台，不落盘就只能靠感觉）。
 *
 * 用法：
 *   node scripts/check-boot-budget.mjs                 # 校验
 *   node scripts/check-boot-budget.mjs --update        # 用各形态最近 10 次重写基线
 *   node scripts/check-boot-budget.mjs --file=<路径>    # 显式指定历史文件（CI 用）
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BUDGET = join(ROOT, "scripts", "boot-budget.json");
/** 取最近多少次做中位数：太少受单次抖动影响，太多对近期回归不敏感。 */
const WINDOW = 10;
/** 首帧允许的退化幅度。20% 是「能感觉到但可能是噪声」的分界。 */
const TOLERANCE = 1.2;
/** 分段波动天然更大（索引那一段取决于工程大小），只提示不判失败。 */
const STAGE_TOLERANCE = 1.5;
/** 少于这个样本数不给结论。 */
const MIN_SAMPLES = 3;
/** 没有 mode 字段的老行一律算安装版：它们绝大多数来自 `tauri build` 出的 exe。 */
const DEFAULT_MODE = "app";

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};

function median(values) {
  const nums = values.filter((v) => typeof v === "number");
  if (!nums.length) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/** 默认按平台找 Tauri 的 config_dir。identifier 以 tauri.conf.json 为准，别硬编码。 */
function defaultHistoryFile() {
  const conf = readFileSync(join(ROOT, "src-tauri", "tauri.conf.json"), "utf8");
  const identifier = JSON.parse(conf).identifier;
  if (!identifier) return null;
  if (process.platform === "win32") {
    const base = process.env.APPDATA ?? join(homedir(), "AppData", "Roaming");
    return join(base, identifier, "boot-history.jsonl");
  }
  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Application Support", identifier, "boot-history.jsonl");
  }
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), identifier, "boot-history.jsonl");
}

function readHistory(file) {
  if (!file || !existsSync(file)) return { rows: [], legacy: 0 };
  let legacy = 0;
  const rows = readFileSync(file, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        // 半截行（写到一半被杀）不该拖垮整份历史
        return [];
      }
    })
    .filter((row) => typeof row.firstFrameMs === "number")
    .filter((row) => {
      // 🔴 2026-11-22 之前的历史没有 mode 字段，形态不可判定（同一份文件里 dev 的
      // 8~23s 与安装版 1.7~2.2s 混在一起）。猜一个形态写进基线，就是给门禁造一个
      // 假基线——宁可丢弃：它们对「分形态比较」这件事没有信息量。
      if (typeof row.mode !== "string") {
        legacy += 1;
        return false;
      }
      return true;
    });
  return { rows, legacy };
}

/** 按形态分组，保留原始时间顺序（数组末尾最新）。 */
function byMode(rows) {
  const out = new Map();
  for (const row of rows) {
    if (!out.has(row.mode)) out.set(row.mode, []);
    out.get(row.mode).push(row);
  }
  return out;
}

/** 一个形态的统计：首帧中位数 + 各段中位数。 */
function summarize(recent) {
  const stageNames = [...new Set(recent.flatMap((r) => Object.keys(r.stages ?? {})))];
  return {
    firstFrameMs: median(recent.map((r) => r.firstFrameMs)),
    stages: Object.fromEntries(
      stageNames.map((name) => [name, median(recent.map((r) => r.stages?.[name]))]),
    ),
    samples: recent.length,
  };
}

/** 读基线文件，兼容没有 modes 的旧格式（顶层 firstFrameMs 视为安装版）。 */
function readBudget() {
  if (!existsSync(BUDGET)) return null;
  const raw = JSON.parse(readFileSync(BUDGET, "utf8"));
  if (raw.modes && typeof raw.modes === "object") return { ...raw, modes: raw.modes };
  if (typeof raw.firstFrameMs === "number") return { ...raw, modes: { [DEFAULT_MODE]: raw } };
  return null;
}

function update(groups) {
  const prev = readBudget();
  const modes = { ...(prev?.modes ?? {}) };
  const skipped = [];

  for (const [mode, rows] of groups) {
    const recent = rows.slice(-WINDOW);
    if (recent.length < MIN_SAMPLES) {
      skipped.push(`${mode}（${recent.length}/${MIN_SAMPLES} 次）`);
      continue;
    }
    modes[mode] = { ...summarize(recent), updatedAt: new Date().toISOString() };
  }

  if (!Object.keys(modes).length) {
    console.log(`⚠️ 没有任何形态达到 ${MIN_SAMPLES} 次样本，基线未写入。`);
    return;
  }
  const next = { machine: hostname(), modes };
  writeFileSync(BUDGET, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  console.log(`✅ 启动基线已更新（本机 ${next.machine}）`);
  for (const [mode, b] of Object.entries(modes)) {
    console.log(`   ${mode}：首帧 ${b.firstFrameMs} ms（${b.samples} 次中位数）`);
    for (const [name, ms] of Object.entries(b.stages ?? {})) {
      if (typeof ms === "number") console.log(`      ${name}: ${ms} ms`);
    }
  }
  if (skipped.length) console.log(`   样本不足、未更新：${skipped.join("、")}`);
}

function check(groups, budget, file) {
  // 指纹不符：别人的基线对这台机器没有意义，宁可跳过也不制造假红/假绿。
  if (budget.machine && budget.machine !== hostname()) {
    console.log(
      `⚠️ 基线来自另一台机器（${budget.machine}），跳过本机校验。\n   「启动变慢」是同机比较，跨机不可比；需要本机基线就运行 npm run boot:update。`,
    );
    return 0;
  }

  const lines = [];
  const failures = [];
  let compared = 0;

  for (const [mode, base] of Object.entries(budget.modes)) {
    const rows = (groups.get(mode) ?? []).slice(-WINDOW);
    if (!base?.firstFrameMs || rows.length < MIN_SAMPLES) {
      lines.push(`   · ${mode}：样本不足（${rows.length}/${MIN_SAMPLES}），跳过`);
      continue;
    }
    const current = summarize(rows);
    const delta = ((current.firstFrameMs - base.firstFrameMs) / base.firstFrameMs) * 100;
    const slow = current.firstFrameMs > base.firstFrameMs * TOLERANCE;
    compared += 1;
    lines.push(
      `${slow ? "❌" : "✅"} ${mode} 首帧：${current.firstFrameMs} ms（基线 ${base.firstFrameMs} ms，${delta >= 0 ? "+" : ""}${delta.toFixed(1)}%，${rows.length} 次）`,
    );

    for (const [name, ms] of Object.entries(current.stages)) {
      const stageBase = base.stages?.[name];
      if (!stageBase || typeof ms !== "number") continue;
      if (ms > stageBase * STAGE_TOLERANCE) {
        lines.push(`     · 分段「${name}」${ms} ms（基线 ${stageBase} ms）明显变慢`);
      }
    }

    if (slow) {
      failures.push(
        `${mode} 比本机基线慢 ${delta.toFixed(0)}%（${current.firstFrameMs} ms vs ${base.firstFrameMs} ms），超过 ${Math.round((TOLERANCE - 1) * 100)}% 容差`,
      );
    }
  }

  if (!compared) {
    console.log(`⚠️ 没有形态达到 ${MIN_SAMPLES} 次样本，跳过。\n   数据文件：${file ?? "未定位到"}（正常启动几次应用后自动生成）`);
    return 0;
  }

  for (const line of lines) console.log(line);
  if (failures.length) {
    console.error("");
    for (const msg of failures) console.error(`❌ ${msg}`);
    console.error("先确认是不是启动路径上多了同步 IO（`check-boot-path` 只拦目录遍历，拦不住读配置/建连接）。");
    console.error("确实是这台机器变慢（换了杀软/磁盘满），用 --update 重置基线。");
    return 1;
  }
  console.log("（同机滚动基线：跨机器不可比，别拿 CI 的数字当结论）");
  return 0;
}

function main() {
  const file =
    opt("file") ?? (opt("config-dir") ? join(opt("config-dir"), "boot-history.jsonl") : defaultHistoryFile());
  const { rows, legacy } = readHistory(file);
  const groups = byMode(rows);

  if (!rows.length) {
    const tail = legacy ? `\n   其中 ${legacy} 条是 2026-11-22 之前的老记录（无 mode 字段，形态不可判定），已忽略。` : "";
    console.log(
      `⚠️ 没有可用于分形态比较的启动历史（0 条），跳过。${tail}\n   数据文件：${file ?? "未定位到"}（正常启动几次应用后自动生成）`,
    );
    return 0;
  }

  if (flag("update")) {
    update(groups);
    return 0;
  }

  const budget = readBudget();
  if (!budget) {
    console.log("⚠️ 没有 scripts/boot-budget.json，跳过。确认后运行 --update 生成并一起提交。");
    return 0;
  }
  return check(groups, budget, file);
}

process.exit(main());
