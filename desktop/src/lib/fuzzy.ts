/**
 * 「转到文件 / 类型 / 命令」的模糊匹配。
 *
 * 子序列匹配（`vbo` → `VoucherBO`），得分鼓励：连续命中、落在词首（开头 / 分隔符后 / 驼峰大写）。
 * 用动态规划取最优落点而不是贪心——贪心会把 `bo` 匹配到 `Voucher` 里的 `o`，而不是用户想要的 `BO`。
 * 文本都很短（文件名 / 路径），先做一次 O(n) 的存在性预检，绝大多数不相关的条目在这一步就淘汰了。
 */

/** 命中区间，半开 `[start, end)`，下标按 UTF-16 代码单元。 */
export type Range = [number, number];

export interface FuzzyHit {
  score: number;
  ranges: Range[];
}

const SEPARATOR = /[\\/._\- ]/;

/** 第 j 个字符是不是「词首」：给额外奖励。 */
function boundaryBonus(text: string, j: number): number {
  if (j === 0) return 8;
  const prev = text[j - 1];
  if (SEPARATOR.test(prev)) return 8;
  const cur = text[j];
  // 驼峰边界：前一个是小写、当前是大写
  if (prev !== prev.toUpperCase() && cur !== cur.toLowerCase()) return 6;
  return 0;
}

const CONSECUTIVE = 5;
const GAP_PENALTY = 0.1;
const NEG = -1e9;
type ScoreBuffer = { a: Float64Array; b: Float64Array };

export function fuzzyMatch(query: string, text: string): FuzzyHit | null {
  return match(query.toLowerCase(), text, text.toLowerCase(), true);
}

/** Scoring candidates does not need the backtracking matrix or highlight ranges. */
function match(q: string, text: string, t: string, trace: boolean, buffer?: ScoreBuffer): FuzzyHit | null {
  const n = q.length;
  const m = t.length;
  if (n === 0) return { score: 0, ranges: [] };
  if (n > m) return null;

  // 存在性预检
  let k = 0;
  for (let j = 0; j < m && k < n; j++) if (t[j] === q[k]) k++;
  if (k < n) return null;

  if (n === 1) {
    let score = NEG, at = -1;
    for (let j = 0; j < m; j++) {
      if (t[j] !== q) continue;
      const value = 1 + boundaryBonus(text, j) - j * GAP_PENALTY;
      if (value > score) { score = value; at = j; }
    }
    return { score, ranges: trace ? [[at, at + 1]] : [] };
  }
  if (buffer && buffer.a.length < m) { buffer.a = new Float64Array(m); buffer.b = new Float64Array(m); }
  let previous = buffer?.a ?? new Float64Array(m), next = buffer?.b ?? new Float64Array(m);
  previous.fill(NEG, 0, m);
  const from = trace ? Array.from({ length: n - 1 }, () => new Int32Array(m).fill(-1)) : null;
  for (let j = 0; j < m; j++) {
    if (t[j] === q[0]) previous[j] = 1 + boundaryBonus(text, j) - j * GAP_PENALTY;
  }
  for (let i = 1; i < n; i++) {
    next.fill(NEG, 0, m);
    // run = max(best[i-1][p] + GAP_PENALTY * p)，p ≤ j-2；从「非相邻」的 p 转移要扣跨过的字符数
    let run = NEG;
    let runAt = -1;
    for (let j = i; j < m; j++) {
      const p2 = j - 2;
      if (p2 >= 0 && previous[p2] > NEG) {
        const v = previous[p2] + GAP_PENALTY * p2;
        if (v > run) {
          run = v;
          runAt = p2;
        }
      }
      if (t[j] !== q[i]) continue;
      const bonus = 1 + boundaryBonus(text, j);
      let top = NEG;
      let topFrom = -1;
      const adj = previous[j - 1];
      if (adj > NEG) {
        top = adj + CONSECUTIVE;
        topFrom = j - 1;
      }
      if (runAt >= 0 && run - GAP_PENALTY * (j - 1) > top) {
        top = run - GAP_PENALTY * (j - 1);
        topFrom = runAt;
      }
      if (topFrom >= 0) {
        next[j] = top + bonus;
        if (from) from[i - 1][j] = topFrom;
      }
    }
    [previous, next] = [next, previous];
  }

  let end = -1;
  let score = NEG;
  for (let j = 0; j < m; j++) {
    if (previous[j] > score) {
      score = previous[j];
      end = j;
    }
  }
  if (end < 0) return null;
  if (!from) return { score, ranges: [] };

  const idx: number[] = [];
  for (let i = n - 1, j = end; i >= 0; i--) {
    idx.push(j);
    if (i > 0) j = from[i - 1][j];
  }
  idx.reverse();
  const ranges: Range[] = [];
  for (const j of idx) {
    const last = ranges[ranges.length - 1];
    if (last && last[1] === j) last[1] = j + 1;
    else ranges.push([j, j + 1]);
  }
  return { score, ranges };
}

/** 一个可搜索的文件条目。 */
export interface FileEntry {
  /** 绝对路径（打开用）。 */
  path: string;
  /** 相对工作区根，`/` 分隔。 */
  rel: string;
  name: string;
  /** 所在目录（相对，`/` 分隔）。 */
  dir: string;
}

export interface RankedFile {
  entry: FileEntry;
  score: number;
  /** 命中落在文件名还是整条相对路径上（决定高亮画在哪）。 */
  on: "name" | "rel";
  ranges: Range[];
}

const compareFiles = (a: RankedFile, b: RankedFile) => b.score - a.score || a.entry.name.length - b.entry.name.length || a.entry.rel.localeCompare(b.entry.rel);

/**
 * 文件名优先的排序。文件名（不含扩展名）完全相等 / 前缀 / 子串依次加大奖励，其次才是文件名上的模糊匹配，
 * 最后才退到整条路径。查询里带 `/` 或 `\` 时用户在按路径找，直接只匹配整条路径。
 */
export function rankFiles(files: FileEntry[], query: string, limit: number): RankedFile[] {
  const q = query.trim().replace(/\\/g, "/");
  if (!q || limit <= 0) return [];
  const byPath = q.includes("/");
  const lower = q.toLowerCase();
  const javaName = q.replace(/\.java$/i, "");
  // 完整类名里的点是包分隔符。先精确比较路径后缀，避免同名类被模糊排序挤掉。
  // 真正的点分文件名仍优先按文件名查找（例如 settings.properties）。
  if (!byPath && javaName.includes(".") && !files.some(entry => entry.name.toLowerCase() === lower)) {
    const qualifiedPath = javaName.replace(/\./g, "/").toLowerCase();
    const exact: RankedFile[] = [];
    for (const entry of files) {
      if (!/\.java$/i.test(entry.name)) continue;
      const stem = entry.rel.replace(/\.java$/i, "").toLowerCase();
      if (stem !== qualifiedPath && !stem.endsWith(`/${qualifiedPath}`)) continue;
      exact.push({ entry, score: 200, on: "rel", ranges: [[stem.length - qualifiedPath.length, stem.length]] });
    }
    if (exact.length) return exact.sort((a, b) => a.entry.rel.localeCompare(b.entry.rel)).slice(0, limit);
  }
  const out: RankedFile[] = [];
  const buffer: ScoreBuffer = { a: new Float64Array(128), b: new Float64Array(128) };
  const offer = (hit: RankedFile) => {
    // Only the visible top K needs ordering; sorting every match stalls short queries.
    if (out.length >= limit && compareFiles(hit, out[out.length - 1]) >= 0) return;
    let lo = 0, hi = out.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (compareFiles(hit, out[mid]) < 0) hi = mid; else lo = mid + 1; }
    out.splice(lo, 0, hit);
    if (out.length > limit) out.pop();
  };
  for (const entry of files) {
    if (!byPath) {
      const hit = match(lower, entry.name, entry.name.toLowerCase(), false, buffer);
      if (hit) {
        const stem = entry.name.replace(/\.[^.]*$/, "").toLowerCase();
        let bonus = 0;
        if (stem === lower) bonus = 200;
        else if (stem.startsWith(lower)) bonus = 100;
        else if (stem.includes(lower)) bonus = 60;
        offer({ entry, score: hit.score + bonus, on: "name", ranges: hit.ranges });
        continue;
      }
    }
    const hit = match(lower, entry.rel, entry.rel.toLowerCase(), false, buffer);
    if (hit) offer({ entry, score: hit.score - 20, on: "rel", ranges: hit.ranges });
  }
  return out.map(hit => ({ ...hit, ranges: fuzzyMatch(q, hit.on === "name" ? hit.entry.name : hit.entry.rel)!.ranges }));
}
