/**
 * 跳转定义链路的请求闸门：结果缓存 + leading/trailing 节流。
 *
 * 为什么单独成模块（2026-11-22，上线就绪审计 P1-2）：这两块都是**可单测的纯逻辑**，
 * 而它们的调用方是 Monaco 的 provideDefinition——不整只注册编辑器就跑不到。
 * 缓存键少一个字段、节流少一次补跑，线上表现都是「预览不出来 / 答案是别处符号的」，
 * 必须有用例钉住。langProviders.ts 也已逼近 300 行红线，顺手拆开。
 *
 * 背景：Monaco 在按住 Ctrl 移动鼠标时会对经过的**每个单词**调一次 provideDefinition。
 * 旧实现里每个单词都要走 flushDoc IPC → jdt.ls ask → 回落轻量链
 * （① 声明索引整读当前文件、每个目标再整读校正行号 ② 常驻 resolver ③ 整工作区内容搜索），
 * 一次扫晃就是十几次跨进程请求加几次全盘扫描。
 */

/** 取消 token 的最小形状：Monaco 的 CancellationToken 就长这样，测试里一个对象字面量就够。 */
export interface CancelToken {
  isCancellationRequested: boolean;
}

export interface TtlEntry<T> {
  at: number;
  value: Promise<T>;
}

/** 结果缓存存活期。类声明短时间内不会变；索引重建靠它兜底。 */
export const GATE_CACHE_MS = 30_000;
/** 缓存条目上限：Ctrl+悬停会扫过大量单词，不设上限就是长会话里的线性泄漏。 */
export const GATE_CACHE_MAX = 200;
/**
 * 节流窗口。80ms 约等于「鼠标匀速扫过一行」的量级：窗口内的第一次立刻放行
 * （鼠标停住的那个单词要有即时反馈），末尾再补跑一次兑现最后那个位置。
 */
export const GATE_THROTTLE_MS = 80;

/**
 * 读缓存。过期条目顺手删掉——Map 的 put 不给已存在的键换位置，
 * 不删的话一条过期记录能占到被 size 上限淘汰为止。
 */
export function ttlGet<T>(cache: Map<string, TtlEntry<T>>, key: string, now: number): Promise<T> | undefined {
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (now - hit.at >= GATE_CACHE_MS) {
    cache.delete(key);
    return undefined;
  }
  return hit.value;
}

/** 写缓存。Map 保插入序，超上限淘汰最早插入那条（命中不换位，刻意不是 LRU）。 */
export function ttlSet<T>(cache: Map<string, TtlEntry<T>>, key: string, value: Promise<T>, now: number): void {
  cache.set(key, { at: now, value });
  if (cache.size > GATE_CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

/**
 * 轻量链（①②③）的结果缓存键。
 *
 * 🔴 **位置必须进键**：同一个词在一行里出现多次（`vo.getCode()` 里的 `get`、
 * 两个同名局部变量），少了 line/character 就会把别处符号的答案张冠李戴——
 * 用户点下去跳到错误的行，比不跳更难排查。
 * 其余字段各管一扇失效门：versionId 让编辑过的文档立即失效、epoch 管切换工作区、
 * resolver 管精确解析开关（开之前是 ③ 内容搜索答的，开之后不该再端出来）。
 *
 * 已知残留：同路径文件关掉重开、30 秒内又编辑到同一 versionId 时可能端出旧答案
 * （TTL 兜底）。换内容哈希要每次悬停整文件读一遍，不值得。
 */
export function lightDefinitionCacheKey(p: {
  epoch: number;
  root: string;
  path: string;
  version: number;
  resolver: boolean;
  line: number;
  column: number;
}): string {
  return `${p.epoch}:${p.root}:${p.path}:${p.version}:${p.resolver}:${p.line}:${p.column}`;
}

interface TrailingSlot<T> {
  run: () => Promise<T>;
  resolve: (value: T | null) => void;
  token: CancelToken;
}

/**
 * leading + trailing 节流。
 *
 * 语义（有意为之，别改）：
 * - 窗口内的**第一次**调用立刻执行并兑现自己的 promise（鼠标停住的单词要即时有反馈）；
 * - 窗口内的后续调用只保留**最后一次**，由窗口末尾的定时器补跑并兑现；
 * - 被替换掉的中间调用**不兑现**——它的悬停已被鼠标移走取代，Monaco 对取消 token 的
 *   迟到结果也会忽略；没人引用的 promise 随之被回收；
 * - 补跑前发现 token 已取消（鼠标又走了）也不跑，直接 resolve(null)：没人在等；
 * - 新窗口开启时，上一个窗口攒下的 trailing 作废（用户已经去了别处）。
 *
 * 🔴 trailing 补跑是**必须**的：少它一步，鼠标停在某个单词上时那次调用的 promise
 * 永不兑现，悬停预览永远挂起。
 */
export function createTrailingThrottle<T>(
  windowMs: number,
): (run: () => Promise<T>, token: CancelToken) => Promise<T | null> {
  let windowAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let trailing: TrailingSlot<T> | null = null;

  const dropTrailing = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    trailing = null;
  };

  return (run, token) => {
    const now = Date.now();
    if (now - windowAt >= windowMs) {
      dropTrailing();
      windowAt = now;
      return run();
    }
    return new Promise<T | null>((resolve) => {
      trailing = { run, resolve, token };
      // 已有定时器就不重复挂：到点它会取最新的 trailing（中间的被静默替换）
      if (timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        const pending = trailing;
        trailing = null;
        if (!pending) return;
        if (pending.token.isCancellationRequested) {
          pending.resolve(null);
          return;
        }
        try {
          void pending.run().then(pending.resolve, () => pending.resolve(null));
        } catch {
          pending.resolve(null);
        }
      }, Math.max(0, windowAt + windowMs - now));
    });
  };
}
