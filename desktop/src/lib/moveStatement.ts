/**
 * 语句级上下移动（IDEA「Move Statement Up/Down」）。
 *
 * 没有 AST，所以用一个字符级扫描器：算出每行的花括号/圆括号深度与「代码部分」
 * （字符串内容与注释被剥离），再按 `; { }` 判语句边界。
 *
 * 判不准就不猜，分两种失败：
 * - `not-a-statement`：光标落在空行、半截表达式上 ⇒ 调用方退化成 Monaco 的行级移动；
 * - `boundary`：语句已经贴着 `{` / `}` ⇒ 直接拒绝。把语句搬出代码块只会生成
 *   编译不过的代码，这种情况「什么都不做」比「按行移」更对。
 *
 * 边界判据里 `parenDelta` 不能省：`for (init;\n cond;\n update)` 的中间行同样以
 * `;` 结尾，只看分号会把整个循环头拆成三条语句。
 */

export type MoveDir = "up" | "down";

export interface StatementMove {
  /** 被替换的行区间（0-based，含两端）。行数守恒，只是顺序变了。 */
  from: number;
  to: number;
  /** 该区间的新内容。 */
  text: string[];
  /** 移动后语句块所在的首行（0-based）。 */
  start: number;
  /** 移动后语句块所在的末行（0-based）。 */
  end: number;
  /** 移动后光标应落在的行（0-based）。 */
  cursor: number;
}

export type MoveResult =
  | { ok: true; move: StatementMove }
  | { ok: false; reason: "not-a-statement" | "boundary" };

interface Scan {
  /** 去掉注释与字符串内容后的代码。 */
  code: string[];
  braceBefore: number[];
  braceDelta: number[];
  parenBefore: number[];
  parenDelta: number[];
}

/** 行尾是不是一条语句/一个块的结束。 */
const ENDS_STATEMENT = /[;{}]$/;
/** 行尾是不是可以收尾的 token（分号或右花括号）。 */
const CLOSES = /[;}]$/;

function scanLines(lines: readonly string[]): Scan {
  const code: string[] = [];
  const braceBefore: number[] = [];
  const braceDelta: number[] = [];
  const parenBefore: number[] = [];
  const parenDelta: number[] = [];
  let brace = 0;
  let paren = 0;
  let inBlockComment = false;

  for (const line of lines) {
    braceBefore.push(brace);
    parenBefore.push(paren);
    let i = 0;
    if (inBlockComment) {
      const close = line.indexOf("*/");
      if (close < 0) {
        code.push("");
        braceDelta.push(0);
        parenDelta.push(0);
        continue;
      }
      i = close + 2;
      inBlockComment = false;
    }
    let out = "";
    let d = 0;
    let p = 0;
    let quote: string | null = null;
    for (; i < line.length; i++) {
      const c = line[i];
      if (quote) {
        out += c;
        if (c === "\\") {
          if (i + 1 < line.length) out += line[++i];
          continue;
        }
        if (c === quote) quote = null;
        continue;
      }
      if (c === '"' || c === "'") {
        quote = c;
        out += c;
        continue;
      }
      if (c === "/" && line[i + 1] === "/") break;
      if (c === "/" && line[i + 1] === "*") {
        const close = line.indexOf("*/", i + 2);
        if (close < 0) {
          inBlockComment = true;
          break;
        }
        i = close + 1;
        continue;
      }
      if (c === "{") { brace++; d++; } else if (c === "}") { brace--; d--; } else if (c === "(") { paren++; p++; } else if (c === ")") { paren--; p--; }
      out += c;
    }
    code.push(out);
    braceDelta.push(d);
    parenDelta.push(p);
  }
  return { code, braceBefore, braceDelta, parenBefore, parenDelta };
}

/** 从 `line` 所在的语句/块往上、往下扩到完整边界。 */
function blockAt(scan: Scan, line: number): { start: number; end: number } | null {
  const { code, braceBefore, braceDelta, parenBefore, parenDelta } = scan;
  if (line < 0 || line >= code.length) return null;
  const text = code[line].trim();
  if (!text) return null;
  const base = braceBefore[line];

  let start = line;
  if (text.startsWith("}")) {
    // 块尾行按花括号配平找回配对的开头。`} else {` 会停在自身——把 if-else
    // 当成两个块移动没意义，整体移动更接近用户预期。
    let d = 0;
    while (start > 0) {
      d += braceDelta[start];
      if (d === 0) break;
      start--;
    }
    if (d !== 0) return null;
  } else {
    while (start > 0) {
      const prev = code[start - 1].trim();
      if (!prev) break;
      // 上一行不在同一层：往上到了外层 `{`，或往上是内层块的尾巴，都是边界
      if (braceBefore[start - 1] !== base) break;
      // 上一行开了未闭合的圆括号 ⇒ 多行调用的续行，继续往上；
      // 分号只有在括号闭合（不在参数表里）时才算语句结束，
      // 否则 `for (init;\n cond;\n update)` 会被拆成三条。
      const opensParen = parenBefore[start] > parenBefore[start - 1];
      if (!opensParen && parenBefore[start] === 0 && ENDS_STATEMENT.test(prev)) break;
      start--;
    }
  }

  let depth = 0;
  let paren = 0;
  for (let i = start; i < code.length; i++) {
    const row = code[i].trim();
    if (!row) continue;
    depth += braceDelta[i];
    paren += parenDelta[i];
    if (depth < 0) return null;
    if (depth <= 0 && paren <= 0 && CLOSES.test(row)) return { start, end: i };
  }
  return null;
}

/**
 * 把光标（或选区首尾行）所在的语句整体上移/下移一格。
 *
 * `from` / `to` 是 0-based 行号；多行选区会当成「首行所在语句 → 末行所在语句」的
 * 一整段一起移动。
 */
export function moveStatement(lines: readonly string[], from: number, to: number, dir: MoveDir): MoveResult {
  const scan = scanLines(lines);
  const first = blockAt(scan, from);
  if (!first) return { ok: false, reason: "not-a-statement" };
  const last = to === from ? first : blockAt(scan, to);
  if (!last) return { ok: false, reason: "not-a-statement" };
  if (scan.braceBefore[first.start] !== scan.braceBefore[last.start]) return { ok: false, reason: "not-a-statement" };
  const block = { start: first.start, end: Math.max(first.end, last.end) };
  const len = block.end - block.start + 1;
  const offset = from - block.start;

  if (dir === "up") {
    let gap = block.start - 1;
    while (gap >= 0 && !scan.code[gap].trim()) gap--;
    if (gap < 0) return { ok: false, reason: "boundary" };
    if (scan.braceBefore[gap] < scan.braceBefore[block.start]) return { ok: false, reason: "boundary" };
    const prev = blockAt(scan, gap);
    if (!prev || prev.end !== gap) return { ok: false, reason: "not-a-statement" };
    const next = [
      ...lines.slice(block.start, block.end + 1),
      ...lines.slice(prev.end + 1, block.start),
      ...lines.slice(prev.start, prev.end + 1),
    ];
    return {
      ok: true,
      move: {
        from: prev.start,
        to: block.end,
        text: next,
        start: prev.start,
        end: prev.start + len - 1,
        cursor: prev.start + offset,
      },
    };
  }

  let gap = block.end + 1;
  while (gap < scan.code.length && !scan.code[gap].trim()) gap++;
  if (gap >= scan.code.length) return { ok: false, reason: "boundary" };
  // 下一个非空行是块尾 `}`：当前语句是所在块的最后一 条，再往下就要搬出代码块
  if (scan.code[gap].trim().startsWith("}")) return { ok: false, reason: "boundary" };
  if (scan.braceBefore[gap] < scan.braceBefore[block.start]) return { ok: false, reason: "boundary" };
  const after = blockAt(scan, gap);
  if (!after || after.start !== gap) return { ok: false, reason: "not-a-statement" };
  const gapLen = after.start - block.end - 1;
  const afterLen = after.end - after.start + 1;
  const next = [
    ...lines.slice(after.start, after.end + 1),
    ...lines.slice(block.end + 1, after.start),
    ...lines.slice(block.start, block.end + 1),
  ];
  const start = block.start + afterLen + gapLen;
  return {
    ok: true,
    move: {
      from: block.start,
      to: after.end,
      text: next,
      start,
      end: start + len - 1,
      cursor: start + offset,
    },
  };
}
