import { decodeCsvBytes, parseCsv } from "./csvParse";
import { parseJsonRows } from "./jsonRows";
import type { ImportSource } from "./importFile";

/** 纯文本解析同时用于小文件与 Worker；编码、表头及行号口径只有一份。 */
export async function parseImportTextFile(file: File): Promise<ImportSource> {
  if (/\.json$/i.test(file.name)) return { rows: parseJsonRows(await file.text()), encoding: "UTF-8", sheet: "" };
  const { text, encoding } = await decodeCsvBytes(file);
  return { rows: parseCsv(text), encoding, sheet: "" };
}
