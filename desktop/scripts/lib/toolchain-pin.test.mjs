import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const DESKTOP = path.resolve(import.meta.dirname, "..", "..");
const ROOT = path.resolve(DESKTOP, "..");
const WORKFLOW = path.join(ROOT, ".github", "workflows", "build.yml");
const TOOLCHAIN = path.join(DESKTOP, "rust-toolchain.toml");

test("CI 与本地 rust-toolchain.toml 钉同一个 Rust 版本", () => {
  const workflow = fs.readFileSync(WORKFLOW, "utf8");
  const pins = [...workflow.matchAll(/dtolnay\/rust-toolchain@([^\s]+)/g)].map((m) => m[1]);

  assert.ok(pins.length >= 5, `build.yml 里应至少有 5 处 rust-toolchain，实际 ${pins.length}`);
  const unique = [...new Set(pins)];
  assert.equal(unique.length, 1, `rust-toolchain 版本不一致：${unique.join(", ")}`);
  const pin = unique[0];
  assert.match(pin, /^\d+\.\d+\.\d+$/, `必须钉具体版本（收到 ${pin}）；stable 会随 runner 漂移`);

  const toml = fs.readFileSync(TOOLCHAIN, "utf8");
  const channel = toml.match(/^channel\s*=\s*"([^"]+)"/m)?.[1];
  assert.equal(channel, pin, `rust-toolchain.toml 的 channel=${channel}，CI 是 ${pin}`);
});