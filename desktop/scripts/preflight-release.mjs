#!/usr/bin/env node
/**
 * 发版前置检查 CLI（R-4）：tag ↔ 三处版本号 ↔ CHANGELOG。
 *
 * 用法（CI 里由 preflight job 调）：
 *   RELEASE_TAG=v0.6.0 node scripts/preflight-release.mjs
 *
 * 退出码 1 时构建 job 不会启动，runner 时间不会白烧。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkRelease } from "./lib/release-preflight.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const read = (p) => {
  try {
    return fs.readFileSync(p, "utf8");
  } catch {
    return "";
  }
};

const jsonVersion = (p) => {
  try {
    return JSON.parse(read(p)).version ?? null;
  } catch {
    return null;
  }
};

const cargoVersion = () => {
  // [package] 段里的 version，本项目不用 workspace 继承。
  const m = read(path.join(ROOT, "src-tauri/Cargo.toml")).match(
    /^version\s*=\s*"([^"]+)"/m,
  );
  return m ? m[1] : null;
};

const tag = process.env.RELEASE_TAG || "";
const result = checkRelease({
  tag,
  tauriVersion: jsonVersion(path.join(ROOT, "src-tauri/tauri.conf.json")),
  cargoVersion: cargoVersion(),
  packageVersion: jsonVersion(path.join(ROOT, "package.json")),
  changelog: read(path.join(ROOT, "..", "CHANGELOG.md")),
});

if (!result.ok) {
  console.error("\x1b[31m[发版前置检查失败]\x1b[0m 构建 job 不会启动。");
  for (const p of result.problems) console.error(`  ✗ ${p}`);
  console.error(
    "\n修复后再推 tag；若 tag 已经推上去了，不要移动 tag，" +
      "从 main 用 -f release_tag=<tag> 重建。",
  );
  process.exit(1);
}

console.log(`✅ tag ${result.version}：三处版本号与 CHANGELOG 一致。`);
