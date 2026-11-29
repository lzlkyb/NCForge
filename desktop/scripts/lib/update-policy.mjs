/**
 * 强制更新策略的纯函数层。
 *
 * 单独一个模块（而不是全塞进 CLI）的理由与 `release-preflight.mjs` 一致：
 * 「min > latest 必须构建期失败」「默认不强制」这两条都是**一旦判错就把用户锁在
 * 门外**的边界，必须能被 `node --test` 直接钉住，而不是靠跑一遍真发版去验。
 */

/** 策略结构版本。改字段含义时递增，旧客户端会把新文件判为 invalid（fail-open）。 */
export const SCHEMA = 1;

/**
 * 强制生效前的缓冲天数。
 *
 * 1 天是产品决定：给用户一个「今天先干活、明天必须升」的窗口。0 会让发布瞬间
 * 锁死所有人，包括正在保存文件的；调大到 7 天则等于「这周都不会强制」。
 */
export const DEFAULT_GRACE_DAYS = 1;

/** 签名原文的固定前缀。客户端按同一常量剥离，改这里等于改协议。 */
export const POLICY_PREFIX = "NC Forge update policy v1\n";

const DAY_MS = 24 * 60 * 60 * 1000;

/** `x.y.z` / `vX.Y.Z` → [major, minor, patch]；其余返回 null。 */
export function parseVersion(raw) {
  if (typeof raw !== "string") return null;
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(raw.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** 三段的字典序比较；任一非法返回 null（调用方按「配置错误」处理）。 */
export function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return null;
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

/**
 * 生成策略对象。所有校验都在这里，方便单测直接钉边界。
 *
 * @param {object} args
 * @param {string} args.version 本次发布版本（真源：tauri.conf.json）
 * @param {object} [args.policy] release-policy.json 的内容
 * @param {Date}   [args.now]    注入时间，测试用
 */
export function buildPolicy({ version, policy = {}, now = new Date() }) {
  const latestVersion = version;
  // 不强制时 min 仍写 latest：保证 `min <= latest` 恒成立、策略文件语义自洽，
  // 而不是留一个 0.0.0 让客户端去猜「没强制是不是等于不限」。
  const minSupportedVersion = policy.minSupportedVersion || latestVersion;
  const enforced = policy.enforced === true;

  if (!parseVersion(latestVersion)) {
    throw new Error(`版本号不合法: ${latestVersion}`);
  }
  if (!parseVersion(minSupportedVersion)) {
    throw new Error(`minSupportedVersion 不合法: ${minSupportedVersion}（只接受 x.y.z）`);
  }
  if (compareVersions(minSupportedVersion, latestVersion) > 0) {
    throw new Error(
      `minSupportedVersion (${minSupportedVersion}) 高于本次版本 (${latestVersion})：` +
        "这会把所有用户锁死且「更新到最新」也解除不了，拒绝生成策略。",
    );
  }

  const graceDays = Number.isFinite(policy.graceDays) ? policy.graceDays : DEFAULT_GRACE_DAYS;
  if (graceDays < 0) {
    throw new Error(`graceDays 不能为负: ${graceDays}`);
  }

  const graceUntil = new Date(now.getTime() + graceDays * DAY_MS);
  return {
    schema: SCHEMA,
    latestVersion,
    minSupportedVersion,
    enforced,
    graceUntil: graceUntil.toISOString(),
    message:
      (policy.message || "").trim() || `请升级到 v${minSupportedVersion} 后继续使用。`,
    updatedAt: now.toISOString(),
    // 策略自身的有效期 = 缓冲期 + 7 天。过期的策略客户端一律作废（fail-open），
    // 所以这是一道安全阀：忘了撤销的强制最多锁 7 天，不会永久锁下去。
    expiresAt: new Date(graceUntil.getTime() + 7 * DAY_MS).toISOString(),
  };
}

export function signedPolicyDocument(policy, sign) {
  const payload = POLICY_PREFIX + JSON.stringify(policy);
  const signature = sign(payload).trim();
  if (!signature) throw new Error("更新策略缺少签名");
  // 旧客户端不认这个信封，也就不会误读；新客户端验签失败即放行。
  return { payload, signature };
}
