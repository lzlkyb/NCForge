import { defaultTransferOptions, type TransferOptions, type TransferFormat } from "./resultTransfer";

export interface TransferPreset { name: string; options: Partial<TransferOptions> }
const KEY = "ncforge-db-output-presets";
export function lastTransferFormat(mode:"copy"|"file"): Pick<TransferOptions,"format"|"header"> {
  const base=defaultTransferOptions(mode==="copy" ? "tsv" : "xlsx");
  try {const value=sanitizeOptions(JSON.parse(localStorage.getItem(`${KEY}:last:${mode}`) ?? "{}"));return {format:mode==="copy" && value.format==="xlsx" ? "tsv" : value.format ?? base.format,header:value.header ?? base.header};}
  catch {return {format:base.format,header:base.header};}
}
export function rememberTransferFormat(mode:"copy"|"file",options:TransferOptions):void {
  try {localStorage.setItem(`${KEY}:last:${mode}`,JSON.stringify({format:options.format,header:options.header}));} catch { /* Storage may be unavailable; output itself remains usable. */ }
  // 多结果页签同时挂载：对话框里换了格式，其它工具条的入口标记也要跟着变。
  quickListeners.forEach(listener => listener());
}
/**
 * 「复制」下拉里能一键进剪贴板的格式。不含 xlsx / jsonl / update：
 * 那些必须由对话框补表名、保存位置或定位键，拿来做主按钮的默认动作只会报错。
 */
export const quickCopyFormats = ["tsv", "csv", "json", "markdown", "html", "insert", "where"] as const;
export type QuickCopyFormat = (typeof quickCopyFormats)[number];
/**
 * 快捷复制的「上次用的格式」单独存一份，不与 `last:copy`（高级复制对话框）共用：
 * 对话框还带着范围、表名和定位键，混用会让主按钮拿到一个缺参数的格式。
 * 全局一份、不分结果集——用户想记住的是「我习惯贴到哪」，按结果集区分反而猜不到下次是什么。
 */
const QUICK_KEY = `${KEY}:last:quick`;
// 多个结果页签是同时挂载、靠 hidden 切换的；同一个窗口内 storage 事件不会触发，
// 所以在改偏好时主动通知所有已挂载的复制工具条，切过去看到的仍是上次选的格式。
const quickListeners = new Set<() => void>();
export function subscribeQuickCopyFormat(listener: () => void): () => void {
  quickListeners.add(listener);
  return () => { quickListeners.delete(listener); };
}
export function readQuickCopyFormat(): QuickCopyFormat {
  try {
    const value = localStorage.getItem(QUICK_KEY);
    return (quickCopyFormats as readonly string[]).includes(value ?? "") ? value as QuickCopyFormat : "tsv";
  } catch { return "tsv"; }
}
export function rememberQuickCopyFormat(format: QuickCopyFormat): void {
  try { localStorage.setItem(QUICK_KEY, format); } catch { /* Storage may be unavailable; output itself remains usable. */ }
  quickListeners.forEach(listener => listener());
}
/** 导出 / 高级复制记忆的短码，给入口按钮和对话框标题标出「这次实际按什么格式」。 */
export const transferFormatShort: Record<string, string> = {
  tsv: "TSV", csv: "CSV", xlsx: "XLSX", json: "JSON", jsonl: "JSONL", html: "HTML",
  markdown: "MD", insert: "INSERT", where: "IN", update: "UPDATE",
};
/** 快照必须是稳定引用：字符串直接返回即可，供 useSyncExternalStore 在多个结果页签间同步。 */
export function readLastFileFormat(): string { return lastTransferFormat("file").format; }
const fields = ["format", "header", "nullText", "delimiter", "lineEnding", "bom", "spreadsheetSafe", "transpose", "jsonStructure", "includeQuery", "condition", "includeNull"] as const;
export const builtinTransferPresets: TransferPreset[] = [
  { name: "贴到 Excel", options: { format: "tsv", header: "name", spreadsheetSafe: true } },
  { name: "接口 JSON", options: { format: "json", jsonStructure: "objects" } },
  { name: "文档表格", options: { format: "markdown", header: "both" } },
  { name: "主键查询", options: { format: "where", condition: "in" } },
  { name: "NC INSERT", options: { format: "insert", nc: true } },
];
export function readTransferPresets(): TransferPreset[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(stored)) return [];
    return stored.filter(p => p && typeof p.name === "string" && p.name.trim() && p.options && typeof p.options === "object").slice(0, 12)
      .map(p => ({ name: p.name.slice(0, 40), options: sanitizeOptions(p.options) }));
  } catch { return []; }
}
function sanitizeOptions(value: Partial<TransferOptions>): Partial<TransferOptions> {
  const result: Partial<TransferOptions> = {};
  const base = defaultTransferOptions();
  for (const field of fields) if (typeof value[field] === typeof base[field]) Object.assign(result, { [field]: value[field] });
  const formats: TransferFormat[] = ["tsv", "csv", "xlsx", "json", "jsonl", "html", "markdown", "insert", "where", "update"];
  if (result.format !== undefined && !formats.includes(result.format)) delete result.format;
  if (result.header !== undefined && !["name", "zh", "both", "none"].includes(result.header)) delete result.header;
  if (result.lineEnding !== undefined && !["lf", "crlf"].includes(result.lineEnding)) delete result.lineEnding;
  if (result.jsonStructure !== undefined && !["objects", "columns"].includes(result.jsonStructure)) delete result.jsonStructure;
  if (result.condition !== undefined && !["in", "notIn", "where"].includes(result.condition)) delete result.condition;
  return result;
}
export function saveTransferPreset(name: string, options: TransferOptions): TransferPreset[] {
  const trimmed = name.trim().slice(0, 40);
  if (!trimmed) throw new Error("请输入预设名称");
  const next = [...readTransferPresets().filter(p => p.name !== trimmed), { name: trimmed, options: sanitizeOptions(options) }].slice(-12);
  localStorage.setItem(KEY, JSON.stringify(next));
  return next;
}
