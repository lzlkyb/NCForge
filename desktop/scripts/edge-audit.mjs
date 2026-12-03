#!/usr/bin/env node
/* global document, getComputedStyle */
/**
 * 顶光审计（只报不拦，人工跑的检查，不进 CI）。
 *
 * 为什么需要它：`tokens:check` 只能证明「令牌成对定义」，证明不了
 * 「这个浮起面真的吃到了顶光」。2026-12-03 加 --edge-light 时就踩过：
 * 顶光挂在 .wb-content-frame 上，被铺满的子元素整块盖掉，
 * 静态检查全绿、肉眼一点都看不见。
 *
 * 判据不看类名清单（会烂），看**声称**：一条规则的 box-shadow 只要引用了
 * 深度令牌（--sh-card / --sh-pop / --forge-*-depth / --material-pane-depth），
 * 就等于宣称「我是浮起面」；浮起面在深色下必须有 1px 顶光。
 * 新增卡片自动纳入，不需要维护列表。
 *
 * 「有顶光」的硬判据是 `inset 0 1px …`（x=0、y=1px）：整圈描边
 * `inset 0 0 0 1px` 的 y 是 0，不算 —— 否则浅色主题会把每个描边卡片
 * 都误判成"已有顶光"。
 *
 * 用法：
 *   1) npm run vite:dev（端口被占时 npx vite --port 1422）
 *   2) node scripts/edge-audit.mjs --url=http://localhost:1422
 *   3) node scripts/edge-audit.mjs --url=... --strict   # 有缺失时退出码 1
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const SRC = join(ROOT, "src");

const argv = process.argv.slice(2);
const urlArg = argv.find((a) => a.startsWith("--url="));
const TARGET_URL = urlArg ? urlArg.slice("--url=".length) : "http://localhost:1420";
const STRICT = argv.includes("--strict");

/** 深度令牌 = "我是一个浮起的面"的声明。按钮深度不算：按钮靠 --forge-highlight 自带顶光。 */
const DEPTH_TOKENS = [
  "--sh-card",
  "--sh-pop",
  "--shadow-pop",
  "--forge-card-depth",
  "--forge-menu-depth",
  "--forge-float-depth",
  "--material-pane-depth",
];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith(".css")) out.push(p);
  }
  return out;
}

/** 顶层逗号切分：rgba(0,0,0,.2), 0 1px 2px #fff 只能切一次。 */
function splitTopLevel(text, sepChar) {
  const parts = [];
  let depth = 0;
  let cur = "";
  for (const ch of text) {
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    if (ch === sepChar && depth === 0) {
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts.map((s) => s.trim()).filter(Boolean);
}

/** `:is(a, b)` 展开成多条独立选择器 —— 项目大量用 :is()，不展开等于放弃一半覆盖面。 */
function expandIs(sel) {
  const idx = sel.indexOf(":is(");
  if (idx === -1) return [sel];
  let depth = 0;
  let end = -1;
  for (let i = idx + 3; i < sel.length; i += 1) {
    if (sel[i] === "(") depth += 1;
    else if (sel[i] === ")") {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end === -1) return [sel];
  const head = sel.slice(0, idx);
  const inner = sel.slice(idx + 4, end);
  const tail = sel.slice(end + 1);
  const out = [];
  for (const opt of splitTopLevel(inner, ",")) {
    for (const rest of expandIs(`${head}${opt}${tail}`)) out.push(rest);
  }
  return out;
}

/**
 * 取出「可独造/可直查的最后一个复合选择器」。
 * 前缀（.forge-controls / html.dark / .app-shell）直接丢掉：实测页面里
 * html 本来就带这些，造出裸元素即可命中同一条规则。
 * 返回 null 表示这条分支测不了（兄弟组合符、伪类、伪元素）。
 */
function parseBuildable(branch) {
  const trimmed = branch.trim();
  if (!trimmed) return null;
  if (/[>+~]/.test(trimmed)) return null;
  const parts = trimmed.split(/\s+/);
  const compound = parts[parts.length - 1];
  if (/::?[a-z-]+\(/.test(compound)) return null;
  if (/:(?!not\()/.test(compound)) return null;
  if (!/[.#[]/.test(compound)) return null;

  const tagMatch = compound.match(/^([a-z][a-z0-9]*)/i);
  const tag = tagMatch ? tagMatch[1].toLowerCase() : "div";
  const classes = [...compound.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
  const attrs = {};
  for (const m of compound.matchAll(/\[([\w-]+)(?:[~|^$*]?=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g)) {
    const name = m[1];
    const value = m[2] ?? m[3] ?? m[4] ?? "";
    if (name === "class") {
      if (value) classes.push(...value.split(/\s+/).filter(Boolean));
    } else if (name === "id") attrs.id = value;
    else attrs[name] = value;
  }
  if (!classes.length && !Object.keys(attrs).length) return null;
  return { tag, classes: classes.join(" "), attrs, query: compound, source: trimmed };
}

function collectFloating(cssFiles) {
  const seen = new Map();
  const skipped = new Map();
  for (const { path, raw } of cssFiles) {
    const text = raw.replace(/\/\*[\s\S]*?\*\//g, "");
    const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
    let m;
    while ((m = ruleRe.exec(text))) {
      const selector = m[1].trim();
      const body = m[2];
      if (!/box-shadow\s*:/.test(body)) continue;
      if (!DEPTH_TOKENS.some((t) => body.includes(`var(${t}`))) continue;
      for (const branch of splitTopLevel(selector.replace(/^@[^{]*/, ""), ",")) {
        for (const expanded of expandIs(branch)) {
          const buildable = parseBuildable(expanded);
          if (!buildable) {
            if (!skipped.has(expanded)) skipped.set(expanded, path);
            continue;
          }
          const key = `${buildable.tag}|${buildable.classes}|${JSON.stringify(buildable.attrs)}`;
          if (!seen.has(key)) seen.set(key, { ...buildable, file: path });
        }
      }
    }
  }
  return { candidates: [...seen.values()], skipped: [...skipped.entries()] };
}

/** 已人工判读、确认「不该有顶光」的例外。加在这里而不是改判据：
 *  判据要能抓新问题，例外必须逐条留理由，否则下次没人知道为什么它不算红。 */
const ACCEPTED = [
  ['data-ui-style="glass"', "glass 档有自带 sheen（--material-sheen），混 classic 顶光会双高光"],
  [".ncf-peek", "单行浮条，抬成面板高度会读成弹窗"],
  [".wb-start-panel", "页面内嵌框，不是浮起面（R4.4 第 2 条）"],
  [".update-glow", "光晕层，不是面板"],
  ["monaco-hover", "Monaco 内联样式覆盖，外部 CSS 改不动"],
  ["parameter-hints-widget", "同上，Monaco 参数提示"],
  ["dbx-suggest-fit", "同上，SQL 补全浮窗"],
];

/** 有顶光 = 存在一个 `inset 0 1px …` 的层。整圈描边（y=0）不算。
 *  注意 Chrome 序列化把 inset 放末尾：`rgba(...) 0px 1px 0px 0px inset`，
 *  所以判的是「inset 层里的第一组 px 是 0 / 1」，不是「inset 后面跟 0 1px」。 */
function hasTopLight(shadow) {
  if (!shadow || shadow === "none") return false;
  return splitTopLevel(shadow, ",").some((layer) => {
    if (!/inset/.test(layer)) return false;
    const m = layer.match(/(-?[\d.]+)px\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+(-?[\d.]+)px/);
    return Boolean(m) && Number(m[1]) === 0 && Number(m[2]) === 1;
  });
}

async function main() {
  const cssFiles = walk(SRC).map((f) => ({ path: relative(ROOT, f).split(sep).join("/"), raw: readFileSync(f, "utf8") }));
  const { candidates, skipped } = collectFloating(cssFiles);
  if (!candidates.length) {
    console.error("❌ 没找到任何引用深度令牌的规则，审计器可能已失效");
    process.exit(1);
  }

  const { chromium } = await import("playwright");
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(TARGET_URL, { waitUntil: "domcontentloaded", timeout: 30000 }).catch(() => {
    console.error(`❌ 打不开 ${TARGET_URL}。先起 dev server（端口被占时 npx vite --port 1422）`);
    process.exit(1);
  });
  await page.waitForTimeout(1500);

  /** 先在真实 DOM 里查（最准），查不到再造一个等价元素（覆盖当前未渲染的弹层）。 */
  const measure = (rows) =>
    page.evaluate((items) => {
      const out = [];
      for (const item of items) {
        let shadow = null;
        let mode = "合成";
        try {
          const real = document.querySelectorAll(item.query);
          if (real.length) {
            shadow = getComputedStyle(real[0]).boxShadow;
            mode = "真实";
          }
        } catch {
          /* 选择器非法就当查不到 */
        }
        if (shadow === null) {
          const el = document.createElement(item.tag || "div");
          if (item.classes) el.className = item.classes;
          for (const [k, v] of Object.entries(item.attrs || {})) el.setAttribute(k, v);
          el.style.position = "fixed";
          el.style.left = "-99999px";
          el.style.top = "0";
          document.body.appendChild(el);
          shadow = getComputedStyle(el).boxShadow;
          el.remove();
        }
        out.push({ shadow, mode });
      }
      return out;
    }, rows);

  await page.evaluate(() => document.documentElement.classList.add("dark"));
  const dark = await measure(candidates);
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  const light = await measure(candidates);
  await browser.close();

  const missing = [];
  const accepted = [];
  console.log(`深度令牌 ${DEPTH_TOKENS.length} 个 · 浮起面 ${candidates.length} 条\n`);
  candidates.forEach((c, i) => {
    const ok = hasTopLight(dark[i].shadow);
    const exception = ok ? null : ACCEPTED.find(([needle]) => c.source.includes(needle));
    if (!ok && !exception) missing.push(c);
    if (exception) accepted.push([c, exception[1]]);
    const mark = ok ? "ok  " : exception ? "skip" : "MISS";
    const lightNote = hasTopLight(light[i].shadow) ? "浅色亦有" : "浅色无";
    console.log(
      `${mark} ${c.source.slice(0, 44).padEnd(46)} ${c.file.padEnd(28)} ${dark[i].mode}/${lightNote}`,
    );
  });

  console.log(`\n深色带顶光 ${candidates.length - missing.length - accepted.length}/${candidates.length}（另有 ${accepted.length} 条已判读例外）`);
  if (accepted.length) {
    console.log("\n已判读例外：");
    for (const [c, why] of accepted) console.log(`  · ${c.source}   —— ${why}`);
  }
  if (missing.length) {
    console.log("\n缺失清单（人工判读：该补顶光，还是它本就该是凹面）：");
    for (const c of missing) console.log(`  · ${c.source}   ${c.file}`);
  }
  if (skipped.length) {
    console.log(`\n盲区 ${skipped.length} 条（兄弟组合符/伪类/伪元素，造不出等价元素，靠截图看）：`);
    for (const [sel, file] of skipped.slice(0, 12)) console.log(`  · ${sel}   ${file}`);
    if (skipped.length > 12) console.log(`  · …其余 ${skipped.length - 12} 条`);
  }
  if (STRICT && missing.length) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
