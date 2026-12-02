/**
 * 字段补全主行文案。
 *
 * NC 用户先认中文名，再认列名；类型只用于写比较条件。表名在单表或别名就是表本名时
 * 没有消歧价值，只在“别名不是表名”时提示一次。推荐依据等长文留给文档/预览。
 */

/**
 * 候选行里显示的对象名。
 *
 * NC 的中文名常带括号补充（组织范围、扩展说明），列表行只保留主名；完整名仍出现在
 * 预览/文档里。不做字符截断——名称列优先换行，说明列才允许省略。
 */
export function listDisplayName(name?: string | null): string {
  const raw = name?.trim() ?? "";
  if (!raw) return "";
  const short = raw.replace(/（[^（）]*）|\([^()]*\)/g, "").replace(/\s+/g, " ").trim();
  return short || raw;
}

/** 别名不是表本名时返回短表名；否则返回空串。 */
export function columnTableHint(alias?: string | null, table?: string | null): string {
  return alias && table && alias.toLowerCase() !== table.toLowerCase() ? table : "";
}

export const joinLabelParts = (...parts: (string | null | undefined)[]) =>
  parts.map((part) => part?.trim() ?? "").filter(Boolean).join(" · ");

export function columnCompletionLabel({ name, zh, full, qualifier, alias, table, showTable = true }: {
  name: string;
  zh?: string | null;
  full?: string | null;
  /** 已限定时的前缀（别名优先，没有别名就用表名）。 */
  qualifier?: string | null;
  alias?: string | null;
  table?: string | null;
  /** 列表本身只来自一张表（如 `m.` 之后）时不再逐行重复表名。 */
  showTable?: boolean;
}): { label: string; description?: string } {
  const description = joinLabelParts(zh, showTable ? columnTableHint(alias, table) : "", full);
  return { label: qualifier ? `${qualifier}.${name}` : name, description: description || undefined };
}