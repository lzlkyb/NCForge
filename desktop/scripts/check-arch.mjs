#!/usr/bin/env node
/**
 * 架构门禁：依赖方向。
 *
 * 为什么有这条（2026-11-28 对标 DBX 的结论）：`source-size` 只管「文件多大」，
 * 管不了「谁不许依赖谁」。DBX 用 `scripts/core-architecture.test.mjs` 在 CI 里
 * 校验 workspace 依赖与源码归属，硬规定「下层 crate 不得反向依赖 core」。我们
 * 有 19 项门禁，唯独没有这一项 —— 于是 `db_*.rs` 想 `use crate::commands` 只要
 * 编译得过就没人拦，分层靠人记。
 *
 * 设计取舍：**只放「现在就是绿」的规则，零基线、零豁免**。棘轮（`--update` 吸收
 * 存量）在这里是反模式：依赖方向一旦允许「暂时违反」，就永远违反。新规则要先
 * 把违规改干净再进来。
 *
 * 用法：
 *   node scripts/check-arch.mjs
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const desktop = resolve(here, "..");
const srcTauri = join(desktop, "src-tauri", "src");
const srcLib = join(desktop, "src", "lib");

function walk(dir, ext, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "target" || e.name === "node_modules") continue;
      walk(p, ext, out);
    } else if (ext.some((x) => e.name.endsWith(x))) {
      out.push(p);
    }
  }
  return out;
}

/** `db_*.rs` —— 数据库层（引擎、驱动、导入导出、表结构）。 */
const dbLayer = () =>
  readdirSync(srcTauri)
    .filter((n) => n.startsWith("db_") && n.endsWith(".rs"))
    .map((n) => join(srcTauri, n));

/** 前端 SQL 纯逻辑：可以被 jsdom 单测直接跑，不许把 monaco 拖进来。
 *  （2026-11-12 的教训：`sqlBillHint.ts` 一旦 import monaco，测试就炸在
 *  `document.queryCommandSupported` 上。当时只写在 MEMORY 里，现在机器守。）*/
const PURE_SQL = [
  "sqlLex.ts",
  "sqlDanger.ts",
  "sqlSplit.ts",
  "sqlScope.ts",
  "sqlScopeLinks.ts",
  "sqlTokens.ts",
  "sqlEditable.ts",
  "sqlTxControl.ts",
  "sqlTemplates.ts",
  "sqlStatementTitle.ts",
  "sqlHoverText.ts",
  "sqlBillHint.ts",
];

/** 规则表。每条：id / why / files() / pattern / hint。 */
const RULES = [
  {
    id: "db-no-commands",
    why: "数据库层反向依赖应用层（commands）会让引擎无法脱离 Tauri 单测，也意味着分层倒置",
    files: dbLayer,
    pattern: /crate::commands\b/,
    hint: "把需要的逻辑下沉到 db_*.rs，由 commands 调你，而不是你调 commands",
  },
  {
    id: "db-no-svn-lang",
    why: "数据库层与 SVN / 语言服务 / 工程树无关，互相引用只说明职责串了",
    files: dbLayer,
    pattern: /crate::(svn|lang|compile|workspace_projects)\b/,
    hint: "把共用部分抽成独立小模块，别让数据库层伸手到别的业务域",
  },
  {
    id: "sql-pure-no-monaco",
    why: "monaco 只能在浏览器环境初始化；纯逻辑文件引入它会让单测直接崩在 document 上",
    files: () => PURE_SQL.map((n) => join(srcLib, n)).filter((p) => exists(p)),
    pattern: /from\s+["'](?:\.\/monacoSetup|monaco-editor)/,
    hint: "纯逻辑只依赖 sqlLex 之类的词法层；需要 monaco 的（CodeAction/Provider）另开文件",
  },
  {
    id: "engine-call-needs-blocking",
    why: "call_blocking / raw_call_blocking 是阻塞调用，在 async 命令里直调会占住 Tauri 运行时线程（一个慢查询卡住整个窗口）",
    files: () => walk(join(srcTauri, "commands"), [".rs"]),
    pattern: /\.(?:raw_)?call_blocking\(/,
    hint: "同文件必须有 spawn_blocking 包住整段阻塞逻辑；async 命令请改走 EngineHandle::call_async",
  },
];

function exists(p) {
  try {
    readFileSync(p);
    return true;
  } catch {
    return false;
  }
}

const problems = [];

for (const rule of RULES) {
  for (const file of rule.files()) {
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    // 第 4 条是「同文件必须出现 X」的正向约束，不是禁匹配。
    if (rule.id === "engine-call-needs-blocking") {
      if (rule.pattern.test(text) && !/spawn_blocking/.test(text)) {
        problems.push({ rule, file, line: firstLine(text, rule.pattern), text: "" });
      }
      continue;
    }
    // 注释里提到路径不算违规：只认 `use` / `import` 与代码中的全路径引用。
    const hits = text.split(/\r?\n/).flatMap((line, i) => {
      if (!rule.pattern.test(line)) return [];
      const trimmed = line.trim();
      if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) return [];
      return [{ n: i + 1, line: trimmed }];
    });
    if (hits.length) problems.push({ rule, file, hits });
  }
}

function firstLine(text, re) {
  const lines = text.split(/\r?\n/);
  return lines.findIndex((l) => re.test(l)) + 1;
}

if (problems.length) {
  console.error("❌ 架构门禁未通过（依赖方向）：");
  for (const p of problems) {
    console.error(`\n   [${p.rule.id}] ${relative(desktop, p.file)}`);
    console.error(`     为什么：${p.rule.why}`);
    if (p.hits) {
      for (const h of p.hits.slice(0, 5)) console.error(`     ${String(h.n).padStart(4)}: ${h.line}`);
      if (p.hits.length > 5) console.error(`     …还有 ${p.hits.length - 5} 处`);
    } else {
      console.error(`     ${String(p.line).padStart(4)}: 调了 *_blocking 但同文件没有 spawn_blocking`);
    }
    console.error(`     怎么改：${p.rule.hint}`);
  }
  console.error("\n   规则表在 scripts/check-arch.mjs 的 RULES；新增规则前先让现状变绿。");
  process.exit(1);
}

console.log(`✅ 架构门禁通过（${RULES.length} 条规则：${RULES.map((r) => r.id).join(" / ")}）`);
