import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GATE_CACHE_MAX,
  GATE_CACHE_MS,
  GATE_THROTTLE_MS,
  createTrailingThrottle,
  lightDefinitionCacheKey,
  ttlGet,
  ttlSet,
  type CancelToken,
  type TtlEntry,
} from "./langDefinitionGate";

const KEY = {
  epoch: 1,
  root: "D:\\proj",
  path: "D:\\proj\\src\\A.java",
  version: 7,
  resolver: false,
  line: 10,
  column: 5,
};

describe("lightDefinitionCacheKey", () => {
  it("同参数同键", () => {
    expect(lightDefinitionCacheKey(KEY)).toBe(lightDefinitionCacheKey({ ...KEY }));
  });

  // 🔴 回归钉：键里少 line/character，一行里同名符号（两个局部变量、重复的方法名）
  // 就会张冠李戴——用户点下去跳到错误的行，比不跳更难排查。
  it("位置进键：同一行同一个词的不同列各答各的", () => {
    expect(lightDefinitionCacheKey(KEY)).not.toBe(lightDefinitionCacheKey({ ...KEY, column: 9 }));
    expect(lightDefinitionCacheKey(KEY)).not.toBe(lightDefinitionCacheKey({ ...KEY, line: 11 }));
  });

  it("每扇失效门各管一个字段", () => {
    const base = lightDefinitionCacheKey(KEY);
    expect(lightDefinitionCacheKey({ ...KEY, version: 8 })).not.toBe(base); // 编辑过的文档
    expect(lightDefinitionCacheKey({ ...KEY, epoch: 2 })).not.toBe(base); // 切换工作区
    expect(lightDefinitionCacheKey({ ...KEY, resolver: true })).not.toBe(base); // 精确解析开关
    expect(lightDefinitionCacheKey({ ...KEY, path: "D:\\proj\\src\\B.java" })).not.toBe(base);
    expect(lightDefinitionCacheKey({ ...KEY, root: "D:\\other" })).not.toBe(base);
  });
});

describe("ttlGet / ttlSet", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("窗口内命中，且在途请求共享同一条 promise", () => {
    vi.useFakeTimers();
    const cache = new Map<string, TtlEntry<string>>();
    const inFlight = new Promise<string>((resolve) => setTimeout(() => resolve("v"), 1000));
    ttlSet(cache, "k", inFlight, Date.now());
    expect(ttlGet(cache, "k", Date.now())).toBe(inFlight);
  });

  it("过期不命中，且过期条目被删掉", () => {
    vi.useFakeTimers();
    const cache = new Map<string, TtlEntry<string>>();
    ttlSet(cache, "k", Promise.resolve("v"), Date.now());
    vi.advanceTimersByTime(GATE_CACHE_MS - 1);
    expect(ttlGet(cache, "k", Date.now())).toBeDefined();
    vi.advanceTimersByTime(1);
    expect(ttlGet(cache, "k", Date.now())).toBeUndefined();
    expect(cache.has("k")).toBe(false);
  });

  it("超上限淘汰最早插入那条；命中不换位（刻意不是 LRU）", () => {
    vi.useFakeTimers();
    const cache = new Map<string, TtlEntry<number>>();
    for (let i = 0; i < GATE_CACHE_MAX; i += 1) ttlSet(cache, `k${i}`, Promise.resolve(i), Date.now());
    // 反复命中最早那条：LRU 会保住它，这里刻意不会
    for (let i = 0; i < 5; i += 1) expect(ttlGet(cache, "k0", Date.now())).toBeDefined();
    ttlSet(cache, "new", Promise.resolve(-1), Date.now());
    expect(cache.has("k0")).toBe(false);
    expect(cache.has("k1")).toBe(true);
    expect(cache.has("new")).toBe(true);
    expect(cache.size).toBe(GATE_CACHE_MAX);
  });
});

describe("createTrailingThrottle", () => {
  const TOKEN: CancelToken = { isCancellationRequested: false };

  afterEach(() => {
    vi.useRealTimers();
  });

  it("窗口内的第一次立刻执行并兑现", async () => {
    vi.useFakeTimers();
    const gate = createTrailingThrottle<string>(GATE_THROTTLE_MS);
    const runs: string[] = [];
    const p = gate(async () => { runs.push("a"); return "a"; }, TOKEN);
    expect(runs).toEqual(["a"]); // 不等定时器，同步就跑
    await expect(p).resolves.toBe("a");
  });

  it("窗口内只保留最后一次：末尾补跑并兑现，中间的静默替换", async () => {
    vi.useFakeTimers();
    const gate = createTrailingThrottle<number>(GATE_THROTTLE_MS);
    const runs: number[] = [];
    const run = (n: number) => async () => { runs.push(n); return n; };
    const first = gate(run(1), TOKEN);
    const dropped = gate(run(2), TOKEN);
    const last = gate(run(3), TOKEN);
    expect(runs).toEqual([1]);
    await vi.advanceTimersByTimeAsync(GATE_THROTTLE_MS);
    await expect(last).resolves.toBe(3);
    await expect(first).resolves.toBe(1);
    expect(runs).toEqual([1, 3]);
    // 被替换掉的中间调用不兑现（悬停已被鼠标移走取代，没人等它）
    const droppedState = await Promise.race([dropped.then(() => "settled" as const), Promise.resolve("pending" as const)]);
    expect(droppedState).toBe("pending");
  });

  // 🔴 回归钉：少这次补跑，鼠标停在某个单词上时那次调用的 promise 永不兑现，
  // 悬停预览永远挂起。
  it("补跑前 token 已取消：不跑，直接兑现 null", async () => {
    vi.useFakeTimers();
    const gate = createTrailingThrottle<number>(GATE_THROTTLE_MS);
    const runs: number[] = [];
    const cancelled: CancelToken = { isCancellationRequested: true };
    await gate(async () => { runs.push(1); return 1; }, TOKEN);
    const p = gate(async () => { runs.push(2); return 2; }, cancelled);
    await vi.advanceTimersByTimeAsync(GATE_THROTTLE_MS);
    await expect(p).resolves.toBeNull();
    expect(runs).toEqual([1]);
  });

  it("新窗口开启时，上一个窗口攒下的 trailing 作废", async () => {
    vi.useFakeTimers();
    const gate = createTrailingThrottle<number>(GATE_THROTTLE_MS);
    const runs: number[] = [];
    const run = (n: number) => async () => { runs.push(n); return n; };
    await gate(run(1), TOKEN);
    const stale = gate(run(2), TOKEN); // trailing，定时器挂在 windowAt+80
    // 主线程被一段同步活计堵过整个窗口：时钟跳过 80ms，但定时器还没轮到
    // （advanceTimersByTime 会把到点的定时器打掉，构造不出这个场景，必须 setSystemTime；
    // 假时钟起点是安装时刻的真实时间，只能相对它跳，不能写 epoch 字面量）
    vi.setSystemTime(new Date(Date.now() + 2 * GATE_THROTTLE_MS));
    const fresh = gate(run(3), TOKEN); // 新窗口 → leading，作废 stale
    expect(runs).toEqual([1, 3]);
    await vi.advanceTimersByTimeAsync(10 * GATE_THROTTLE_MS); // 旧定时器已清，不会补刀
    await expect(fresh).resolves.toBe(3);
    expect(runs).toEqual([1, 3]);
    const staleState = await Promise.race([stale.then(() => "settled" as const), Promise.resolve("pending" as const)]);
    expect(staleState).toBe("pending"); // 没人等的 promise 就地悬空，由 GC 回收
  });

  it("leading 的失败照旧抛给调用方（不吞）", async () => {
    vi.useFakeTimers();
    const gate = createTrailingThrottle<number>(GATE_THROTTLE_MS);
    await expect(gate(async () => { throw new Error("boom"); }, TOKEN)).rejects.toThrow("boom");
  });

  it("trailing 补跑抛错时兑现 null，不把定时器炸掉", async () => {
    vi.useFakeTimers();
    const gate = createTrailingThrottle<number>(GATE_THROTTLE_MS);
    await gate(async () => 1, TOKEN);
    const p = gate(async () => { throw new Error("late"); }, TOKEN);
    await vi.advanceTimersByTimeAsync(GATE_THROTTLE_MS);
    await expect(p).resolves.toBeNull();
    // 后续调用仍正常：闸门没有被炸坏
    const after = gate(async () => 2, TOKEN);
    await expect(after).resolves.toBe(2);
  });

  it("窗口边界：差一拍算窗口内，满一拍算新窗口", async () => {
    vi.useFakeTimers();
    const gate = createTrailingThrottle<number>(GATE_THROTTLE_MS);
    const runs: number[] = [];
    const run = (n: number) => async () => { runs.push(n); return n; };
    await gate(run(1), TOKEN);
    await vi.advanceTimersByTimeAsync(GATE_THROTTLE_MS - 1);
    const inside = gate(run(2), TOKEN); // 还在窗口内 → trailing
    expect(runs).toEqual([1]);
    await vi.advanceTimersByTimeAsync(1); // 补跑 2，同时窗口闭合
    await expect(inside).resolves.toBe(2);
    const next = gate(run(3), TOKEN); // 距上次 leading 已满一拍 → 新 leading
    expect(runs).toEqual([1, 2, 3]);
    await expect(next).resolves.toBe(3);
  });
});
