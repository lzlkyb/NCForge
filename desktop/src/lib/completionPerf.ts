/**
 * 补全分段耗时采样（dev 构建默认开启，生产需显式打开 `localStorage["nc.completionPerf"]="1"`）。
 *
 * 为什么需要：大文件补全 1165ms 那条数字，现有探针只测到「LSP 往返」一段。
 * 用户真实感受到的延迟是四段串起来的，不拆开就只能猜该改哪一层。
 * 段名与 `docs/三处性能瓶颈-归因与方案-2026-11-28.md` §1.1 一一对应：
 *
 *   sync    T1 文档同步：`context()` 里的 `flushDoc`（IPC + didChange）
 *   lsp     T2 jdt.ls 往返：`textDocument/completion`
 *   convert T3 候选转换：LSP item → Monaco item（Markdown / Range 构造）
 *   render  T4 渲染：provider 返回后到下一帧绘制完成
 *   catalog 旁路：`ncforge/typeCompletion` 全库类名（与 lsp 并发，不参与串行求和）
 *
 * 采集成本：一次补全约 10 次 `performance.now()`，微秒级，不改变补全行为——
 * 只读时间，不插入 await、不改参数（这是 P0-1 的验收条件之一）。
 *
 * 与 `interactionBudget.ts` 的区别：那边量的是「敲字→上屏」，含整个 React 提交；
 * 这边只量补全这一个 provider 内部，段间可归因。
 */

export type Segment = "sync" | "catalog" | "lsp" | "convert" | "render";

/** 串行路径：用户等待的时间是这四段相加（catalog 与 lsp 并发，故不计入）。 */
export const SERIAL_SEGMENTS: readonly Segment[] = ["sync", "lsp", "convert", "render"];
export const ALL_SEGMENTS: readonly Segment[] = ["sync", "lsp", "convert", "render", "catalog"];

export type SegSample = { seg: Segment; ms: number; at: number };
export type SegSummary = { n: number; p50: number; p95: number; max: number };

const CAP = 500;
const FLAG = "nc.completionPerf";

function flagOn(): boolean {
  try {
    return globalThis.localStorage?.getItem(FLAG) === "1";
  } catch {
    return false;
  }
}

/** 生产构建默认零成本；要量打包版就显式置 flag 后重启。 */
export const ENABLED = import.meta.env.DEV || flagOn();

let samples: SegSample[] = [];

const clock = (): number =>
  typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();

/** 最近秩百分位，与 `interactionBudget.percentile` 同口径；不夹 0 不插值，便于人工核对。 */
function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank))];
}

/** 记一次开始时刻。未启用时返回 0，调用方无需分支。 */
export function begin(): number {
  return ENABLED ? clock() : 0;
}

export function record(seg: Segment, startedAt: number): void {
  if (!startedAt) return;
  recordAt(seg, clock() - startedAt);
}

export function recordAt(seg: Segment, ms: number): void {
  if (!ENABLED || !Number.isFinite(ms) || ms < 0) return;
  samples.push({ seg, ms, at: Date.now() });
  if (samples.length > CAP) samples = samples.slice(-CAP);
}

/**
 * 结算「到下一帧绘制完成」。
 *
 * 单 rAF 在**绘制之前**执行，测不到上屏；套一层 `setTimeout(0)` 让回调排在本帧之后，
 * 才接近用户感知（与 `interactionBudget.settle` 同一个理由）。
 */
export function settlePaint(seg: Segment, startedAt: number): void {
  if (!startedAt) return;
  const done = () => record(seg, startedAt);
  if (typeof requestAnimationFrame !== "function") {
    setTimeout(done, 0);
    return;
  }
  requestAnimationFrame(() => setTimeout(done, 0));
}

export function summarize(list: SegSample[] = samples): Partial<Record<Segment, SegSummary>> {
  const grouped = new Map<Segment, number[]>();
  for (const s of list) {
    const arr = grouped.get(s.seg) ?? [];
    arr.push(s.ms);
    grouped.set(s.seg, arr);
  }
  const out: Partial<Record<Segment, SegSummary>> = {};
  for (const seg of ALL_SEGMENTS) {
    const values = grouped.get(seg);
    if (!values?.length) continue;
    const sorted = [...values].sort((a, b) => a - b);
    out[seg] = {
      n: values.length,
      p50: Math.round(percentile(sorted, 50)),
      p95: Math.round(percentile(sorted, 95)),
      max: Math.round(Math.max(...values)),
    };
  }
  return out;
}

export function snapshot(): { enabled: boolean; samples: SegSample[]; summary: Partial<Record<Segment, SegSummary>> } {
  return { enabled: ENABLED, samples: [...samples], summary: summarize() };
}

export function clear(): void {
  samples = [];
}

/** dev 下挂到 `window.__ncCompletion`：`copy(JSON.stringify(window.__ncCompletion.snapshot()))`。 */
export function installCompletionPerf(): void {
  (globalThis as unknown as { __ncCompletion?: unknown }).__ncCompletion = { snapshot, clear, segments: ALL_SEGMENTS, version: 1 };
}
