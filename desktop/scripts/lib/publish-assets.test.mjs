import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const root = path.resolve(import.meta.dirname, "../../..");
// Windows runner 安装自带的 PowerShell 5.1；本机不一定安装 pwsh（PowerShell 7）。
const powershell = process.platform === "win32" ? "powershell.exe" : "pwsh";
const workflow = fs.readFileSync(path.join(root, ".github/workflows/build.yml"), "utf8").replaceAll("\r\n", "\n");
const publish = workflow.split("\n  publish:\n")[1];
const step = publish.split("      - name: 收集发布资产\n")[1];
// 执行真实工作流脚本：只断言路径文字无法发现全新 runner 上误读工作目录的问题。
const script = step.split("        run: |\n")[1].split(/\n(?= {6}- )/)[0]
  .split("\n").map((line) => line.replace(/^ {10}/, "")).join("\n");

function fixture(t, { mac = false, missingPolicy = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ncforge-publish-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (name, data) => {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  };
  const policy = JSON.stringify({ payload: "signed artifact policy", signature: "fixture" });
  write("release-input/windows/app.exe", "installer");
  write("release-input/windows/app.exe.sig", "signature");
  write("release-input/windows/runtime.zip", "resource pack");
  if (!missingPolicy) write("release-input/windows/update-policy.json", policy);
  // 残留的工作目录策略不能替代本次构建产物。
  if (missingPolicy) write("desktop/dist/update-policy.json", "stale policy");
  const platforms = { "windows-x86_64": { url: "https://example.test/app.exe" } };
  if (mac) {
    write("release-input/macos/app.app.tar.gz", "mac updater");
    write("release-input/macos/app.app.tar.gz.sig", "mac signature");
    write("release-input/macos/app.zip", "mac download");
    platforms["darwin-aarch64"] = { url: "https://example.test/app.app.tar.gz" };
  }
  write("desktop/dist/updater.json", JSON.stringify({ platforms }));
  write("desktop/dist/resources.json", JSON.stringify({ packs: [{ url: "https://example.test/runtime.zip" }] }));
  // PowerShell 5.1 按系统代码页读无 BOM 的脚本；显式 UTF-8 BOM 保住中文错误文案。
  write("collect.ps1", `\uFEFF$ErrorActionPreference = "Stop"\n${script}`);
  const result = spawnSync(powershell, ["-NoProfile", "-File", path.join(dir, "collect.ps1")], {
    cwd: dir, encoding: "utf8", timeout: 30_000,
  });
  assert.ifError(result.error);
  return { dir, policy, result };
}

for (const mac of [false, true]) {
  test(`publish 在全新 runner 上收集${mac ? "双平台" : "Windows"}产物及签名策略`, { skip: process.platform !== "win32" }, (t) => {
    const { dir, policy, result } = fixture(t, { mac });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(fs.readFileSync(path.join(dir, "dist-out/update-policy.json"), "utf8"), policy);
    assert.equal(fs.existsSync(path.join(dir, "dist-out/app.app.tar.gz")), mac);
    assert.ok(fs.existsSync(path.join(dir, "dist-out/runtime.zip")));
  });
}

test("publish 拒绝缺策略的构建产物，即使工作目录残留旧策略", { skip: process.platform !== "win32" }, (t) => {
  const { dir, result } = fixture(t, { missingPolicy: true });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /update-policy\.json/);
  assert.equal(fs.existsSync(path.join(dir, "dist-out/update-policy.json")), false);
});
