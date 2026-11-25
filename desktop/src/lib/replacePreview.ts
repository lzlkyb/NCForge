import type { MatchRange, SearchHit } from "./search";

/** 结果行：全部工程范围由后端结果补上工程归属（`lib/searchResults::ResultHit` 同形）。 */
type PlanHit = SearchHit & { project?: string; root?: string };

/**
 * 「全部替换」的纯计算：确认框里要给用户看的**预计改动面**与**预览**。
 *
 * 单独放一个文件（不并进 `search.ts`）：`search.ts` 顶层 import 了 tauri 的
 * invoke，node 单测引它会把 `@tauri-apps/api` 拖进 jsdom 之外的环境。
 * 本项目已经踩过两次同类坑（renameSymbol → renameEdits、dbActions → dbResultActions）。
 */

/**
 * 把一行文本按命中的 UTF-16 区间替换掉，返回替换后的样子。
 *
 * 区间是后端给的 **UTF-16 偏移**，正好是 JS 字符串下标。区间可能超出（后端
 * 截断过行文本），这里夹一次是防线——夹不住的空区间直接跳过。
 * 正则模式**不要用这个函数**：后端的 `$1` 展开语义与 JS 不同，预览会骗人。
 */
export function previewReplacedLine(text: string, ranges: MatchRange[], replacement: string): string {
  if (ranges.length === 0) return text;
  let out = "";
  let at = 0;
  for (const r of ranges) {
    const start = Math.max(at, Math.min(r.start, text.length));
    const end = Math.max(start, Math.min(r.end, text.length));
    out += text.slice(at, start) + replacement;
    at = end;
  }
  return out + text.slice(at);
}

export interface ReplacePlanFile {
  path: string;
  /** 所属工程（「全部工程」范围才有）：同名路径跨工程时不混淆。 */
  project?: string;
  /** 该文件里的命中处数。 */
  count: number;
}

/** 一个工程的预计改动面（确认框里按工程念，SVN 还原是按 wc 做的）。 */
export interface ReplacePlanProject {
  project: string;
  root?: string;
  files: number;
  hits: number;
}

export interface ReplacePlan {
  /** 涉及的文件数（跨工程同名路径算多个）。 */
  files: number;
  /** 命中总处数。 */
  hits: number;
  /** 按搜索顺序取的前若干个文件（确认框里列出来，剩下的合并成一行）。 */
  top: ReplacePlanFile[];
  /** `top` 之外还有几个文件。 */
  rest: number;
  /** 按工程的改动面；命中不带工程归属（组件范围）时为空。 */
  byProject: ReplacePlanProject[];
}

/**
 * 汇总一份搜索结果会被改动多少。
 *
 * ⚠️ 这是**预计值**：搜索有 `maxResults` 上限、替换有自己的时间预算，
 * 两者覆盖范围相同但不保证数量一致（搜索被截断时实际会改得更多）。
 * 调用方必须把这一点写进界面，不能让用户以为「就是 N 处」。
 */
export function replacePlan(hits: PlanHit[], maxTop = 8): ReplacePlan {
  const counts = new Map<string, ReplacePlanFile>();
  const byProject = new Map<string, ReplacePlanProject>();
  let total = 0;
  for (const h of hits) {
    // 按**处**计，不按行计：一行里出现 4 次就是 4 处。以前这里每行 +1，确认框
    // 说「3 处」而替换完报「12 处」——这是直接改磁盘、不进撤销历史的一次性动作，
    // 确认框的数字是用户唯一的下手依据，不能偏小。
    const n = h.ranges.length || 1;
    total += n;
    // 键带工程根：同一个 `util.java` 在两个工程里都有命中时是**两个文件**，
    // 按 path 单键合并会把「2 个文件」念成「1 个文件」。
    const key = `${h.root ?? ""}\u0000${h.path}`;
    const file = counts.get(key);
    if (file) file.count += n;
    else counts.set(key, { path: h.path, project: h.project, count: n });
    if (h.project) {
      const group = byProject.get(h.project);
      if (group) {
        if (!file) group.files += 1;
        group.hits += n;
      } else {
        byProject.set(h.project, { project: h.project, root: h.root, files: 1, hits: n });
      }
    }
  }
  const top: ReplacePlanFile[] = [];
  let rest = 0;
  let i = 0;
  for (const file of counts.values()) {
    if (i < maxTop) top.push(file);
    else rest += 1;
    i += 1;
  }
  return { files: counts.size, hits: total, top, rest, byProject: [...byProject.values()] };
}
