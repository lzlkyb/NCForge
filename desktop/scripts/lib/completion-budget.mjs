/**
 * 补全分段耗时表（纯函数，供 completion-budget.mjs 与单测共用）。
 *
 * 段定义的真源是 `src/lib/completionPerf.ts`，语义解释的真源是
 * `docs/三处性能瓶颈-归因与方案-2026-11-28.md` §1.1。这里只做分组、占比与排版，
 * 不负责采集——采集在 dev 构建里，导出方式见 `window.__ncCompletion`。
 *
 * 为什么不算「预算」而算「占比」：补全延迟的合理值取决于文件大小与工程规模，
 * 卡一个绝对毫秒数只会逼人调阈值。真正要回答的是「四段里谁最大」，
 * 那决定了下一刀切哪一层。
 */

/** 串行路径：用户等待 = 这四段相加。catalog 与 lsp 并发，不参与占比。 */
export const SERIAL = ["sync", "lsp", "convert", "render"];

export const SEGMENTS = {
  sync: { label: "T1 文档同步", note: "flushDoc → IPC → didChange" },
  lsp: { label: "T2 jdt.ls 往返", note: "textDocument/completion" },
  convert: { label: "T3 候选转换", note: "LSP item → Monaco item" },
  render: { label: "T4 渲染上屏", note: "provider 返回 → 下一帧" },
  catalog: { label: "旁路 TypeCatalog", note: "ncforge/typeCompletion（与 T2 并发）" },
};

function pct(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank))];
}

/** 采集端可能给 { summary }（已聚合）或 { samples }（原始）；两种都吃。 */
export function normalize(input) {
  if (!input || typeof input !== "object") return { summary: {} };
  if (input.summary && typeof input.summary === "object") return { summary: input.summary };
  if (Array.isArray(input.samples)) return { summary: groupSamples(input.samples) };
  return { summary: {} };
}

export function groupSamples(samples) {
  const grouped = new Map();
  for (const s of samples) {
    if (!s || typeof s.seg !== "string" || !Number.isFinite(s.ms) || s.ms < 0) continue;
    const arr = grouped.get(s.seg) ?? [];
    arr.push(s.ms);
    grouped.set(s.seg, arr);
  }
  const out = {};
  for (const [seg, values] of grouped) {
    out[seg] = {
      n: values.length,
      p50: Math.round(pct(values, 50)),
      p95: Math.round(pct(values, 95)),
      max: Math.round(Math.max(...values)),
    };
  }
  return out;
}

/**
 * @returns {{ rows: object[], dominant: string|null, serialP50: number, unmeasured: string[] }}
 */
export function evaluate(summary) {
  const measured = summary ?? {};
  const rows = [];
  const unmeasured = [];

  let serialP50 = 0;
  for (const seg of SERIAL) {
    const m = measured[seg];
    if (m && m.n) serialP50 += m.p50;
  }

  // 串行四段固定在前（没采到也要占一行，否则"少了一段"看不出来）；
  // 其余按采集端实际出现的顺序排在后面——catalog 与将来新增的段都不会被吃掉。
  const order = [...SERIAL, ...Object.keys(measured).filter((s) => !SERIAL.includes(s))];
  for (const seg of order) {
    const meta = SEGMENTS[seg] ?? { label: `（未知段 ${seg}）`, note: "采集端新增，未登记在这里" };
    const m = measured[seg];
    if (!m || !m.n) {
      unmeasured.push(seg);
      rows.push({ seg, label: meta.label, note: meta.note, n: 0, p50: "-", p95: "-", max: "-", share: "-", serial: SERIAL.includes(seg) });
      continue;
    }
    const serial = SERIAL.includes(seg);
    const share = serial && serialP50 > 0 ? `${Math.round((m.p50 / serialP50) * 100)}%` : "-";
    rows.push({ seg, label: meta.label, note: meta.note, n: m.n, p50: m.p50, p95: m.p95, max: m.max, share, serial });
  }

  let dominant = null;
  let best = -1;
  for (const seg of SERIAL) {
    const m = measured[seg];
    if (m && m.n && m.p50 > best) {
      best = m.p50;
      dominant = seg;
    }
  }
  return { rows, dominant, serialP50, unmeasured };
}

export function formatTable(rows) {
  const head = ["段", "含义", "样本", "p50", "p95", "max", "占串行"];
  const body = rows.map((r) => [
    r.label,
    r.note,
    String(r.n),
    String(r.p50),
    String(r.p95),
    String(r.max),
    r.share,
  ]);
  const widths = head.map((h, i) => Math.max(displayWidth(h), ...body.map((b) => displayWidth(b[i]))));
  const pad = (s, w) => s + " ".repeat(Math.max(0, w - displayWidth(s)));
  const line = (cells) => cells.map((c, i) => pad(c, widths[i])).join("  ");
  return [line(head), widths.map((w) => "-".repeat(w)).join("  "), ...body.map(line)].join("\n");
}

/** 中文按 2 列宽算，否则表格会歪。 */
function displayWidth(text) {
  let w = 0;
  for (const ch of String(text)) w += /[\u4e00-\u9fff\uff00-\uffef]/.test(ch) ? 2 : 1;
  return w;
}
