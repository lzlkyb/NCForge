#!/usr/bin/env node
/**
 * generate-update-policy.mjs
 *
 * 把「本次发版是否强制更新」编译成客户端读取的 `update-policy.json`。
 *
 * 输入：
 *   - 版本真源：src-tauri/tauri.conf.json 的 `version`
 *   - 发版策略：desktop/release-policy.json（发版时由 `release.mjs --force/--min/--grace` 写入）
 *   - 可选 `POLICY_OUTPUT` 指定输出路径，默认 desktop/dist/update-policy.json
 *
 * 为什么不把字段塞进 updater.json：那份文件由 tauri-plugin-updater 解析，
 * 自定义字段是拿别人的 schema 赌未来；而且策略要能独立热更（改强制范围不必重发安装包）。
 *
 * 🔴 默认不强制：release-policy.json 缺失或没有 `enforced: true` 时一律输出
 * `enforced: false`。发版脚本每次都会重写这个文件里的 enforced 字段，所以
 * 「上次发过强制、这次忘了关」不可能发生 —— 默认值由脚本保证，不靠人记。
 *
 * 🔴 min > latest 直接构建期失败：策略要求升到一个还不存在的版本，会把用户锁死
 * 且「更新到最新」也解除不了。客户端也有同样的 fail-open 校验，这里是第二道。
 *
 * 🔴 签不出来就失败：未签名的策略会被客户端判为无效（fail-open）⇒ 强制形同虚设，
 * 而且没有任何报错。宁可在 CI 里红，也不要静默失效。
 */

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { buildPolicy, signedPolicyDocument } from "./lib/update-policy.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CONF_PATH = path.join(ROOT, "src-tauri", "tauri.conf.json");
const POLICY_SRC = path.join(ROOT, "release-policy.json");
const OUTPUT = process.env.POLICY_OUTPUT || path.join(ROOT, "dist", "update-policy.json");

function fail(msg) {
  console.error(`\x1b[31m[ERROR]\x1b[0m ${msg}`);
  process.exit(1);
}
function info(msg) {
  console.log(`\x1b[36m[INFO]\x1b[0m ${msg}`);
}

function signPolicy(payload) {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "ncforge-policy-"));
  const input = path.join(dir, "policy.txt");
  try {
    fs.writeFileSync(input, payload, "utf-8");
    const cli = path.join(ROOT, "node_modules", "@tauri-apps", "cli", "tauri.js");
    if (!fs.existsSync(cli)) throw new Error(`找不到 tauri CLI: ${cli}（先 npm ci）`);
    // 与安装包签名共用同一对密钥。CLI 的 TAURI_SIGNING_PRIVATE_KEY 只接受密钥
    // **字符串**；传文件路径会被当 base64 解码（Invalid symbol 58 = 盘符的 ':'）。
    // 检测到路径时改走 TAURI_SIGNING_PRIVATE_KEY_PATH，并删掉字符串变量——
    // 两个同时设置时 clap 会报 cannot be used with（v0.7.0 CI 实测）。
    const env = { ...process.env };
    const key = env.TAURI_SIGNING_PRIVATE_KEY;
    if (key && !env.TAURI_SIGNING_PRIVATE_KEY_PATH && fs.existsSync(key)) {
      env.TAURI_SIGNING_PRIVATE_KEY_PATH = key;
      delete env.TAURI_SIGNING_PRIVATE_KEY;
    }
    execFileSync(process.execPath, [cli, "signer", "sign", input], { stdio: "pipe", env });
    return fs.readFileSync(`${input}.sig`, "utf-8");
  } catch (e) {
    const detail = e.stderr ? e.stderr.toString().trim() : e.message;
    throw new Error(`无法签署更新策略，请检查 TAURI_SIGNING_PRIVATE_KEY：${detail}`);
  } finally {
    fs.rmSync(`${input}.sig`, { force: true });
    fs.rmSync(input, { force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function readJson(file, label) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch (e) {
    fail(`${label} 解析失败: ${e.message}`);
  }
}

function main() {
  if (!fs.existsSync(CONF_PATH)) fail(`找不到 tauri.conf.json: ${CONF_PATH}`);
  const conf = readJson(CONF_PATH, "tauri.conf.json");
  if (!conf.version) fail("tauri.conf.json 缺少 version 字段");

  let policy = {};
  if (fs.existsSync(POLICY_SRC)) {
    policy = readJson(POLICY_SRC, "release-policy.json");
  } else {
    info("未找到 release-policy.json，按「不强制更新」生成");
  }

  let result;
  let document;
  try {
    result = buildPolicy({ version: conf.version, policy });
    document = signedPolicyDocument(result, signPolicy);
  } catch (e) {
    fail(e.message);
  }

  fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
  fs.writeFileSync(OUTPUT, JSON.stringify(document, null, 2), "utf-8");
  info(
    `已生成 ${path.relative(ROOT, OUTPUT)}：enforced=${result.enforced} ` +
      `min=${result.minSupportedVersion} latest=${result.latestVersion} graceUntil=${result.graceUntil}`,
  );
  if (result.enforced) {
    console.log(
      `\x1b[33m[WARN]\x1b[0m 本次为强制更新：低于 v${result.minSupportedVersion} 的客户端将在 ` +
        `${result.graceUntil} 之后被拦住。撤销办法是再发一次不带 --force 的版本。`,
    );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
