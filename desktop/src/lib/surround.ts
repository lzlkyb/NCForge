// 「包围为」：把选中的行多缩进一层，前后各加一条模板。
//
// 为什么是纯文本而不是重构：IDEA / Eclipse 的 Surround With 本质就是这样，它不需要
// AST，也不能因为语法暂时不完整就拒绝——用户经常先写半截代码再包一层。所以这里
// 不做语法判断，只做缩进与模板拼接，保证每一行都按「原缩进 + 一层」对齐。

export type SurroundId = "if" | "try" | "for" | "while" | "block";

export interface SurroundAction {
  id: SurroundId;
  label: string;
  /** 浮层右侧的模板预览，尽量短。 */
  tpl: string;
  /** 过滤词：英文键、中文名、拼音首字母。 */
  alias: readonly string[];
}

export const SURROUND_ACTIONS: readonly SurroundAction[] = [
  { id: "if", label: "if 条件包围", tpl: "if () { … }", alias: ["if", "tj", "条件", "判断"] },
  { id: "try", label: "try / catch 包围", tpl: "try { … } catch", alias: ["try", "yc", "异常", "捕获"] },
  { id: "for", label: "for 循环包围", tpl: "for (…) { … }", alias: ["for", "xh", "循环"] },
  { id: "while", label: "while 循环包围", tpl: "while () { … }", alias: ["while", "xh", "循环"] },
  { id: "block", label: "代码块包围", tpl: "{ … }", alias: ["block", "kuai", "块", "花括号"] },
];

interface Template {
  open: string;
  close: readonly string[];
  /** 生成后要选中的占位符，用户可以直接输入条件。 */
  placeholder?: string;
}

const TEMPLATES: Record<SurroundId, Template> = {
  if: { open: "if (COND) {", close: ["}"], placeholder: "COND" },
  try: { open: "try {", close: ["} catch (Exception e) {", "    e.printStackTrace();", "}"] },
  for: { open: "for (int i = 0; i < N; i++) {", close: ["}"], placeholder: "N" },
  while: { open: "while (COND) {", close: ["}"], placeholder: "COND" },
  block: { open: "{", close: ["}"] },
};

/** 缩进单位：NC 二开的源码以 4 空格为主，制表符文件也能正确递进。 */
export const INDENT_UNIT = "    ";

export interface SurroundResult {
  lines: string[];
  /** 包裹后的块在 `lines` 里占的行范围（0-based，含首尾）。 */
  start: number;
  end: number;
  /** 需要选中的占位符；1-based 行号，列从 1 开始。 */
  placeholder?: { line: number; column: number; length: number };
}

function leading(text: string): string {
  return /^[ \t]*/.exec(text)?.[0] ?? "";
}

/**
 * 计算包裹后的整份行序列。`start` / `end` 为 0-based 行号，越界会夹到有效范围。
 *
 * 空行不加缩进：给空行补 4 个空格会在保存时被尾空格清理带走，反而让 diff 抖动。
 */
export function surroundLines(
  lines: readonly string[],
  start: number,
  end: number,
  id: SurroundId,
  indentUnit: string = INDENT_UNIT,
): SurroundResult {
  if (!lines.length) return { lines: [], start: 0, end: 0 };
  const from = Math.max(0, Math.min(start, end, lines.length - 1));
  const to = Math.min(lines.length - 1, Math.max(start, end));
  const indent = leading(lines[from]);
  const inner = lines.slice(from, to + 1).map((line) => (line.trim() ? indentUnit + line : line));
  const template = TEMPLATES[id];
  const block = [
    indent + template.open,
    ...inner,
    ...template.close.map((line) => indent + line),
  ];
  const next = [...lines.slice(0, from), ...block, ...lines.slice(to + 1)];
  const result: SurroundResult = { lines: next, start: from, end: from + block.length - 1 };

  const token = template.placeholder;
  if (token) {
    const at = block[0].indexOf(token);
    if (at >= 0) {
      result.placeholder = { line: from + 1, column: at + 1, length: token.length };
    }
  }
  return result;
}

/**
 * 选区 → 要替换的行范围（1-based，含首尾）。
 *
 * Monaco 拖选到下一行行首时，`endLine` 会比用户真正想选的多一行；末列在第 1 列
 * 要退回去，否则被包进去的是一个空行（多出一对花括号里的空行）。
 */
export function selectedLines(
  start: { line: number; column: number },
  end: { line: number; column: number },
  empty: boolean,
): { start: number; end: number } {
  const startLine = Math.min(start.line, end.line);
  let endLine = Math.max(start.line, end.line);
  if (!empty && end.column === 1 && endLine > startLine) endLine -= 1;
  return { start: startLine, end: endLine };
}

/** 浮层里的过滤：空查询返回全部；否则匹配英文键、中文名、拼音与模板。 */
export function matchSurround(query: string): SurroundAction[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...SURROUND_ACTIONS];
  return SURROUND_ACTIONS.filter((action) => (
    action.id.includes(q)
    || action.label.toLowerCase().includes(q)
    || action.tpl.toLowerCase().includes(q)
    || action.alias.some((word) => word.includes(q))
  ));
}
