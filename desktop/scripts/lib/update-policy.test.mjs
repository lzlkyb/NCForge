import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildPolicy,
  compareVersions,
  parseVersion,
  signedPolicyDocument,
  DEFAULT_GRACE_DAYS,
  SCHEMA,
} from "./update-policy.mjs";

const NOW = new Date("2026-11-29T00:00:00Z");

test("版本解析只认三段数字", () => {
  assert.deepEqual(parseVersion("0.6.0"), [0, 6, 0]);
  assert.deepEqual(parseVersion("v0.6.0"), [0, 6, 0]);
  assert.deepEqual(parseVersion(" 0.6.10 "), [0, 6, 10]);
  assert.equal(parseVersion("0.6"), null);
  assert.equal(parseVersion("0.6.0.1"), null);
  assert.equal(parseVersion("0.6.0-beta"), null);
  assert.equal(parseVersion(undefined), null);
});

test("版本比较是字典序而非数值序", () => {
  assert.ok(compareVersions("0.10.0", "0.9.9") > 0, "10 > 9，不能被字符串比较骗过");
  assert.ok(compareVersions("0.6.0", "0.6.0") === 0);
  assert.ok(compareVersions("v0.5.0", "0.6.0") < 0);
  assert.equal(compareVersions("0.6", "0.6.0"), null);
});

test("缺省配置一律不强制，且 min 写成 latest", () => {
  const policy = buildPolicy({ version: "0.6.1", policy: {}, now: NOW });
  assert.equal(policy.enforced, false);
  assert.equal(policy.latestVersion, "0.6.1");
  assert.equal(policy.minSupportedVersion, "0.6.1", "不强制时 min 也应自洽，不留 0.0.0");
  assert.equal(policy.schema, SCHEMA);
});

test("没有 enforced:true 就绝不强制（发版脚本忘关的兜底）", () => {
  const policy = buildPolicy({
    version: "0.6.1",
    policy: { enforced: "true", minSupportedVersion: "0.6.0" },
    now: NOW,
  });
  assert.equal(policy.enforced, false, "字符串 true 不算，必须是布尔 true");
});

test("强制模式带出 min / message / 缓冲期", () => {
  const policy = buildPolicy({
    version: "0.6.1",
    policy: { enforced: true, minSupportedVersion: "0.6.0", message: "安全修复" },
    now: NOW,
  });
  assert.equal(policy.enforced, true);
  assert.equal(policy.minSupportedVersion, "0.6.0");
  assert.equal(policy.message, "安全修复");
  assert.equal(policy.graceUntil, "2026-11-30T00:00:00.000Z", `默认 ${DEFAULT_GRACE_DAYS} 天`);
  // 有效期 = 缓冲期 + 7 天：忘了撤销的强制最多锁 7 天。
  assert.equal(policy.expiresAt, "2026-12-07T00:00:00.000Z");
});

test("message 缺省时给一句人话，而不是空字符串", () => {
  const policy = buildPolicy({
    version: "0.6.1",
    policy: { enforced: true, minSupportedVersion: "0.6.0" },
    now: NOW,
  });
  assert.match(policy.message, /0\.6\.0/);
});

test("min 高于 latest 必须拒绝生成", () => {
  assert.throws(
    () =>
      buildPolicy({
        version: "0.6.0",
        policy: { enforced: true, minSupportedVersion: "0.6.1" },
        now: NOW,
      }),
    /锁死/,
    "要求升到一个还不存在的版本会让更新也解除不了",
  );
});

test("非法版本号与负缓冲期都拒绝", () => {
  assert.throws(() => buildPolicy({ version: "0.6", now: NOW }), /版本号不合法/);
  assert.throws(
    () => buildPolicy({ version: "0.6.0", policy: { minSupportedVersion: "beta" }, now: NOW }),
    /不合法/,
  );
  assert.throws(
    () => buildPolicy({ version: "0.6.0", policy: { graceDays: -1 }, now: NOW }),
    /不能为负/,
  );
});

test("graceDays 为 0 时立即可锁（缓冲期只由配置决定，不偷偷加一天）", () => {
  const policy = buildPolicy({
    version: "0.6.1",
    policy: { enforced: true, minSupportedVersion: "0.6.0", graceDays: 0 },
    now: NOW,
  });
  assert.equal(policy.graceUntil, NOW.toISOString());
});

test("签名信封：前缀固定、签名非空、载荷可还原", () => {
  const policy = buildPolicy({ version: "0.6.1", now: NOW });
  const doc = signedPolicyDocument(policy, () => "  c2ln  ");
  assert.equal(doc.signature, "c2ln", "两侧空白要去掉，否则客户端解码失败");
  assert.match(doc.payload, /^NC Forge update policy v1\n/);
  const payload = doc.payload.slice("NC Forge update policy v1\n".length);
  assert.deepEqual(JSON.parse(payload), policy);
});

test("签名为空必须抛错，不能产出一个静默无效的策略", () => {
  assert.throws(() => signedPolicyDocument({ schema: SCHEMA }, () => "   "), /缺少签名/);
});
