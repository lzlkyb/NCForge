import { test } from "node:test";
import assert from "node:assert/strict";

import { checkRelease, parseTag } from "./release-preflight.mjs";

const ok = {
  tag: "v0.6.0",
  tauriVersion: "0.6.0",
  cargoVersion: "0.6.0",
  packageVersion: "0.6.0",
  changelog: "# 变更日志\n\n## [Unreleased]\n\n## [0.6.0] - 2026-11-29\n- x\n",
};

test("parseTag 接受 vX.Y.Z 并去掉前缀", () => {
  assert.equal(parseTag("v0.6.0"), "0.6.0");
  assert.equal(parseTag(" v1.12.3 "), "1.12.3");
});

test("parseTag 拒绝不是三段式的 tag", () => {
  for (const t of ["0.6.0", "v0.6", "v0.6.0-rc1", "release-0.6.0", ""]) {
    assert.equal(parseTag(t), null, t);
  }
});

test("三处一致且有 CHANGELOG 段落时通过", () => {
  const r = checkRelease(ok);
  assert.deepEqual(r.problems, []);
  assert.equal(r.ok, true);
  assert.equal(r.version, "0.6.0");
});

test("版本号只改了两处时，逐条指出是哪两处", () => {
  const r = checkRelease({ ...ok, tauriVersion: "0.7.0", cargoVersion: "0.7.0" });
  assert.equal(r.ok, false);
  assert.equal(r.problems.length, 2);
  assert.match(r.problems.join(), /tauri\.conf\.json 是 0\.7\.0/);
  assert.match(r.problems.join(), /Cargo\.toml 是 0\.7\.0/);
});

test("CHANGELOG 缺这个版本段时失败", () => {
  const r = checkRelease({ ...ok, changelog: "# 变更日志\n\n## [Unreleased]\n" });
  assert.equal(r.ok, false);
  assert.match(r.problems.join(), /CHANGELOG\.md 里没有 ## \[0\.6\.0\]/);
});

test("不被相邻版本号误判（0.6.0 不能命中 0.6.01 / 0.6.0-rc1）", () => {
  const r = checkRelease({
    ...ok,
    changelog: "# 变更日志\n\n## [0.6.01]\n## [0.6.0-rc1]\n",
  });
  assert.equal(r.ok, false);
});

test("tag 形式不对时立刻返回，不再报三条版本号差异", () => {
  const r = checkRelease({ ...ok, tag: "0.6.0" });
  assert.equal(r.ok, false);
  assert.equal(r.problems.length, 1);
  assert.equal(r.version, null);
});

test("读不到版本号时说「没读到」而不是「不一致」", () => {
  const r = checkRelease({ ...ok, cargoVersion: null });
  assert.equal(r.ok, false);
  assert.match(r.problems.join(), /Cargo\.toml 里没读到 version/);
});
