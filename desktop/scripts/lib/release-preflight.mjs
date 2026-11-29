/**
 * 发版前置一致性检查（R-4）。
 *
 * 为什么值得放在 CI 的第一个 job：tag 一旦推上去，build-windows 会立刻开始冷编
 * release，半小时后才发现「版本号只改了两处」「CHANGELOG 没这个版本」，代价是
 * 一整轮 runner 时间再加一次 tag 重推（v0.6.0 就是这么白烧的）。
 *
 * 只做**确定性**检查：版本号三处对齐 + CHANGELOG 有这个版本段。它红了就是真错，
 * 不存在「偶发红挡住发版」的问题，所以可以放心让构建 job 依赖它。
 */

const TAG_RE = /^v(\d+\.\d+\.\d+)$/;

/** `v0.6.0` → `0.6.0`；不合法返回 null。 */
export function parseTag(tag) {
  const m = TAG_RE.exec(String(tag ?? "").trim());
  return m ? m[1] : null;
}

/**
 * @param {{tag: string, tauriVersion: string|null, cargoVersion: string|null,
 *          packageVersion: string|null, changelog: string}} input
 * @returns {{ok: boolean, version: string|null, problems: string[]}}
 */
export function checkRelease({
  tag,
  tauriVersion,
  cargoVersion,
  packageVersion,
  changelog,
}) {
  const problems = [];
  const version = parseTag(tag);
  if (!version) {
    problems.push(`tag "${tag}" 不是 vX.Y.Z 形式（例如 v0.6.0）。`);
    return { ok: false, version: null, problems };
  }

  const places = [
    ["src-tauri/tauri.conf.json", tauriVersion],
    ["src-tauri/Cargo.toml", cargoVersion],
    ["package.json", packageVersion],
  ];
  for (const [file, actual] of places) {
    if (!actual) problems.push(`${file} 里没读到 version 字段。`);
    else if (actual !== version) {
      problems.push(`${file} 是 ${actual}，tag 是 ${version}。`);
    }
  }

  // 用 `\]` 卡住右边：否则 tag 0.6.0 会被 `## [0.6.01]` 误判为命中。
  const heading = new RegExp(
    String.raw`(^|\n)##\s*\[${version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\]`,
  );
  if (!heading.test(changelog || "")) {
    problems.push(`CHANGELOG.md 里没有 ## [${version}] 段。`);
  }

  return { ok: problems.length === 0, version, problems };
}
