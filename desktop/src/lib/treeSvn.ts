import { svnStatusLabel, type ChangeItem, type StatusLetter } from "./svn";

export const pathKey = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/**
 * 目录上的改动计数。**三个数必须能对上账**：`total = own + Σ(子目录.total)`。
 *
 * 之所以不是单个数字：树里同一个目录行既可能表示「本层改了几个」，也可能被读成
 * 「这个目录下总共改了几个」。只给一个数，两种读法永远有一种是错的
 * （`pu` 与 `pu/src` 显示同一个 8 就是老版本的症状）。
 */
export interface SvnDirCount {
  /** 递归合计：本层直接改动的文件 + 全部更深层的改动。 */
  total: number;
  /** 本层直接改动的文件数。 */
  own: number;
  byStatus: Partial<Record<StatusLetter, number>>;
  /** 最严重的那个状态；决定徽章颜色。 */
  worst: StatusLetter;
}

/** 严重度：冲突 > 修改 > 新增 > 删除 > 替换 > 缺失 > 受阻 > 合并 > 未纳管。 */
const SEVERITY: StatusLetter[] = ["C", "M", "A", "D", "R", "!", "~", "G", "?"];
const rank = (letter: StatusLetter) => {
  const at = SEVERITY.indexOf(letter);
  return at < 0 ? SEVERITY.length : at;
};
const worstOf = (a: StatusLetter | undefined, b: StatusLetter) =>
  a === undefined || rank(b) < rank(a) ? b : a;

export interface SvnCounts {
  total: number;
  byStatus: Partial<Record<StatusLetter, number>>;
  worst?: StatusLetter;
}

function bump(
  map: Map<string, SvnDirCount>,
  key: string,
  letter: StatusLetter,
  own: boolean,
) {
  const current = map.get(key) ?? { total: 0, own: 0, byStatus: {}, worst: letter };
  current.total += 1;
  if (own) current.own += 1;
  current.byStatus[letter] = (current.byStatus[letter] ?? 0) + 1;
  current.worst = worstOf(current.worst, letter);
  map.set(key, current);
}

/**
 * 把 SVN 改动汇总成「文件 → 状态」与「目录 → 计数」。
 *
 * `own` 与 `total` 一起记：文件视图与分层包视图显示 `total`，扁平包视图显示
 * `own`（子包是同级的独立行，会各自显示自己的数字）。
 */
export function treeSvnIndex(root: string, items: ChangeItem[]) {
  const base = pathKey(root);
  const files = new Map<string, StatusLetter>();
  const directories = new Map<string, SvnDirCount>();
  for (const item of items) {
    const path = pathKey(item.path);
    if (item.ignored || item.isDir || !path.startsWith(base + "/") || files.has(path)) continue;
    files.set(path, item.letter);
    let parent = path.slice(0, path.lastIndexOf("/"));
    let own = true;
    while (parent === base || parent.startsWith(base + "/")) {
      bump(directories, parent, item.letter, own);
      own = false;
      if (parent === base) break;
      parent = parent.slice(0, parent.lastIndexOf("/"));
    }
  }
  return { files, directories };
}

/** 整个工作区的改动汇总：底部条与状态栏共用同一份口径。 */
export function svnStatusCounts(files: ReadonlyMap<string, StatusLetter>): SvnCounts {
  const byStatus: Partial<Record<StatusLetter, number>> = {};
  let worst: StatusLetter | undefined;
  for (const letter of files.values()) {
    byStatus[letter] = (byStatus[letter] ?? 0) + 1;
    worst = worstOf(worst, letter);
  }
  return { total: files.size, byStatus, worst };
}

/** 「N 个文件有本地改动（本层 a · 子项 b）」；扁平包视图单独说「子包另有」。 */
export function svnCountTitle(count: SvnDirCount, scope: "dir" | "package" | "project" = "dir"): string {
  const head = `${count.total} 个文件有本地改动`;
  if (scope === "package") {
    const nested = count.total - count.own;
    return nested > 0 ? `${count.own} 个文件在本包 · 子包另有 ${nested} 个` : `${count.own} 个文件在本包`;
  }
  if (scope === "project") return `${head}（含全部子目录）`;
  return `${head}（本层 ${count.own} · 子项 ${count.total - count.own}）`;
}

/** 读屏用的一句话，避免数字只有颜色/位置含义。 */
export const svnCountDescription = (count: SvnDirCount | undefined) =>
  count && count.total > 0 ? `${count.total} 个文件有本地改动` : undefined;

/**
 * 底部条的一句话：`改动 83 · 冲突 1 · 新增 12`。
 * 顺序固定（冲突最前），只列存在的状态，免得每种组合都长短不一。
 */
export function svnCountParts(counts: SvnCounts): string {
  if (counts.total === 0) return "无本地改动";
  const parts = [`改动 ${counts.total}`];
  for (const letter of SEVERITY) {
    const n = counts.byStatus[letter] ?? 0;
    if (!n || letter === "M") continue;
    parts.push(`${svnStatusLabel[letter]} ${n}`);
  }
  return parts.join(" · ");
}
