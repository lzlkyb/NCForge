#!/usr/bin/env node
/**
 * verify-release-artifacts.mjs —— 发布前的本地自洽校验（publish job 用）。
 *
 * 与 verify-update-chain 的区别：那个脚本按**客户端视角**下载 Release/Gitee 上的
 * 东西（发版后）；这个只看 publish 已经收齐的 dist-out，在**公开 Release 之前**
 * 挡住「清单与产物对不上」：
 *   1. updater.json 的版本 = tauri.conf.json，每个平台的 url 指向本次 tag 的文件
 *   2. 清单里的 signature 与同名 .sig 文件逐字一致，并用内置公钥做真实 minisign 验签
 *      （Ed25519 + Blake2b-512，prehashed）；trusted comment 必须带 version:本次版本
 *   3. resources.json 里每个资源包：文件存在、size / sha256 与清单一致
 *   4. update-policy.json 的 payload 能用同一把公钥验签，且 latest 就是本次版本、
 *      grace/expires 时间自洽
 *   5. 所有 .zip 是真 ZIP（PK\x03\x04）
 *
 * 任一条不过就非零退出；不联网、不依赖第三方包。
 *
 * 用法（在仓库根）：
 *   node desktop/scripts/verify-release-artifacts.mjs dist-out
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { POLICY_PREFIX, compareVersions } from "./lib/update-policy.mjs";

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONF = JSON.parse(fs.readFileSync(path.join(DESKTOP, "src-tauri", "tauri.conf.json"), "utf8"));
const VERSION = CONF.version;
const TAG = `v${VERSION}`;
const assetsDir = path.resolve(process.argv[2] || "dist-out");

const problems = [];
const fail = (m) => {
  problems.push(m);
  console.error(`\x1b[31m[FAIL]\x1b[0m ${m}`);
};
const ok = (m) => console.log(`\x1b[32m[OK]\x1b[0m ${m}`);

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const fileNameOf = (url) => {
  const clean = String(url).split(/[?#]/)[0];
  return decodeURIComponent(clean.slice(clean.lastIndexOf("/") + 1));
};

function publicKey() {
  const b64 = CONF?.plugins?.updater?.pubkey;
  if (!b64) throw new Error("tauri.conf.json 缺少 plugins.updater.pubkey");
  const lines = Buffer.from(b64, "base64").toString("utf8").split("\n");
  const blob = Buffer.from(lines[1] || "", "base64");
  return {
    keyId: blob.subarray(2, 10).toString("hex"),
    key: blob.subarray(10, 42),
  };
}

/** minisign "ED"（prehashed）：对 Blake2b-512(内容) 做 Ed25519 验签。 */
function verifyMinisign(buf, signatureB64, pub) {
  const sigText = Buffer.from(String(signatureB64).trim(), "base64").toString("utf8");
  const lines = sigText.split("\n");
  const sigBlob = Buffer.from(lines[1] || "", "base64");
  if (sigBlob.length < 74) throw new Error("签名块长度不足");
  const keyId = sigBlob.subarray(2, 10).toString("hex");
  if (keyId !== pub.keyId) throw new Error(`keyid 不匹配（签名 ${keyId} / 公钥 ${pub.keyId}）`);
  const prehash = crypto.createHash("blake2b512").update(buf).digest();
  const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), pub.key]);
  const verified = crypto.verify(
    null,
    prehash,
    crypto.createPublicKey({ key: spki, format: "der", type: "spki" }),
    sigBlob.subarray(10, 74),
  );
  if (!verified) throw new Error("minisign 验签失败");
  return lines[2] || "";
}

function verifyPlatformArtifact(pub, target, asset) {
  if (!asset || !asset.signature || !String(asset.signature).trim()) {
    fail(`${target} 缺少签名`);
    return;
  }
  const url = String(asset.url || "");
  if (!url.startsWith("https://")) fail(`${target} url 不是 https：${url}`);
  const name = fileNameOf(url);
  if (!url.endsWith(`/${TAG}/${name}`)) fail(`${target} url 不指向本次 tag：${url}`);

  const file = path.join(assetsDir, name);
  if (!fs.existsSync(file)) {
    fail(`${target} 安装包不存在：${name}`);
    return;
  }
  const sigFile = `${file}.sig`;
  if (!fs.existsSync(sigFile)) {
    fail(`${target} 签名文件不存在：${name}.sig`);
    return;
  }
  const sigText = fs.readFileSync(sigFile, "utf8").trim();
  if (sigText !== String(asset.signature).trim()) {
    fail(`${target} updater.json 的 signature 与 ${name}.sig 不一致`);
  }
  try {
    const trustedComment = verifyMinisign(fs.readFileSync(file), sigText, pub);
    if (!trustedComment.includes(`version:${VERSION}`)) {
      fail(`${target} 签名的 trusted comment 未标注 version:${VERSION}：${trustedComment}`);
    } else {
      ok(`${target}: ${name}（${(fs.statSync(file).size / 1024 / 1024).toFixed(1)}MB 验签通过）`);
    }
  } catch (e) {
    fail(`${target}: ${e.message}`);
  }
}

function verifyResources() {
  const manifestPath = path.join(assetsDir, "resources.json");
  if (!fs.existsSync(manifestPath)) {
    fail("resources.json 不存在");
    return;
  }
  const resources = readJson(manifestPath);
  if (!Array.isArray(resources.packs) || resources.packs.length === 0) {
    fail("resources.json 没有资源包条目");
    return;
  }
  for (const pack of resources.packs) {
    const name = fileNameOf(pack.url);
    if (!String(pack.url || "").startsWith("https://") || !pack.url.endsWith(`/${TAG}/${name}`)) {
      fail(`资源包 ${pack.id} 的 url 不指向本次 tag：${pack.url}`);
    }
    const file = path.join(assetsDir, name);
    if (!fs.existsSync(file)) {
      fail(`资源包 ${pack.id}/${name} 不存在`);
      continue;
    }
    const bytes = fs.readFileSync(file);
    if (bytes.length !== pack.size) fail(`资源包 ${name} 大小 ${bytes.length} ≠ 清单 ${pack.size}`);
    const sha = crypto.createHash("sha256").update(bytes).digest("hex");
    if (sha !== pack.sha256) fail(`资源包 ${name} sha256 与清单不一致`);
  }
  ok(`resources.json：${resources.packs.length} 个资源包 size/sha256 一致`);
}

function verifyPolicy(pub) {
  const file = path.join(assetsDir, "update-policy.json");
  if (!fs.existsSync(file)) {
    fail("update-policy.json 不存在");
    return;
  }
  const doc = readJson(file);
  if (!doc.payload || !doc.signature) {
    fail("update-policy.json 缺少 payload/signature");
    return;
  }
  if (!doc.payload.startsWith(POLICY_PREFIX)) {
    fail("update-policy.json 的 payload 前缀不对");
    return;
  }
  try {
    verifyMinisign(Buffer.from(doc.payload, "utf8"), doc.signature, pub);
  } catch (e) {
    fail(`update-policy.json 验签失败：${e.message}`);
    return;
  }
  const policy = JSON.parse(doc.payload.slice(POLICY_PREFIX.length));
  if (policy.latestVersion !== VERSION) fail(`策略 latestVersion=${policy.latestVersion} ≠ ${VERSION}`);
  if (compareVersions(policy.minSupportedVersion, VERSION) > 0) {
    fail(`策略 minSupportedVersion=${policy.minSupportedVersion} 高于本次版本`);
  }
  if (!(Date.parse(policy.expiresAt) > Date.now())) fail("策略已过期");
  if (!(Date.parse(policy.expiresAt) > Date.parse(policy.graceUntil))) {
    fail("策略 expiresAt 必须晚于 graceUntil");
  }
  ok(`update-policy.json：latest=${policy.latestVersion}，min=${policy.minSupportedVersion}，验签通过`);
}

function verifyZipMagic() {
  const zips = fs.readdirSync(assetsDir).filter((n) => n.endsWith(".zip"));
  if (zips.length === 0) fail("dist-out 里没有任何 zip");
  for (const name of zips) {
    const fd = fs.openSync(path.join(assetsDir, name), "r");
    const head = Buffer.alloc(4);
    try {
      fs.readSync(fd, head, 0, 4, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (head.toString("latin1") !== "PK\x03\x04") fail(`${name} 不是 ZIP`);
  }
  ok(`${zips.length} 个 zip 的 ZIP 头正常`);
}

const updaterPath = path.join(assetsDir, "updater.json");
if (!fs.existsSync(updaterPath)) {
  console.error("找不到 dist-out/updater.json");
  process.exit(1);
}
const updater = readJson(updaterPath);
if (updater.version !== VERSION) fail(`updater.json version=${updater.version} ≠ ${VERSION}`);
if (!updater.platforms?.["windows-x86_64"]) fail("updater.json 缺少 windows-x86_64");
const pub = publicKey();
for (const [target, asset] of Object.entries(updater.platforms || {})) {
  verifyPlatformArtifact(pub, target, asset);
}
verifyResources();
verifyPolicy(pub);
verifyZipMagic();

if (problems.length) {
  console.error(`\n\x1b[31m❌ 发布产物校验失败（${problems.length} 项）\x1b[0m`);
  process.exit(1);
}
console.log(`\x1b[32m✅ 发布产物自洽：${TAG}，${Object.keys(updater.platforms).join(" + ")}\x1b[0m`);