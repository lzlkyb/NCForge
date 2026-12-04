import type { ParsedRows } from "./csvParse";
import { parseImportTextFile } from "./importTextFile";
import { isXlsxFile, sheetToRows } from "./xlsxRows";
import { dbApi } from "./dbApi";

/** 选完文件后的统一中间态：三种来源都归成「表头 + 行」再进映射界面。 */
export interface ImportSource {
  rows: ParsedRows;
  /** 给界面看的来源说明：文本类是实际编码，xlsx 是 "XLSX"。 */
  encoding: string;
  /** 读到的工作表名；非 xlsx 为空串。 */
  sheet: string;
}

/** Worker 每批收到确认后再发下一批，避免一次反序列化整份大表堵住界面。 */
export type ImportFileReply = { meta?: ImportSource; chunk?: string[][]; done?: boolean; error?: string };

/**
 * 按扩展名挑解析器。
 *
 * xlsx 必须走后端：它是 zip，浏览器侧没有解压能力（也不该为一次导入拖进一个表格库）。
 * 其余都是文本，但编码规则不同：JSON 一定是 UTF-8，CSV/TSV 得按字节猜 GBK/UTF-8。
 */
export async function readImportFile(f: File, signal?: AbortSignal): Promise<ImportSource> {
  signal?.throwIfAborted();
  if (isXlsxFile(f.name)) {
    const out = await dbApi.readXlsx(new Uint8Array(await f.arrayBuffer()));
    return { rows: sheetToRows(out), encoding: "XLSX", sheet: out.sheet };
  }
  if (/\.xls$/i.test(f.name)) {
    // 旧 BIFF 格式压根不是 zip。给明路，别让用户以为是文件坏了
    throw new Error("不支持旧版 .xls：请在 Excel 里另存为 .xlsx 或 CSV 再导入");
  }
  // 小文件免建线程；较大文本逐字符解析放到 Worker，读取提示与其它编辑继续响应。
  if (f.size < 256 * 1024) return parseImportTextFile(f);
  if (typeof Worker === "undefined") throw new Error("当前环境无法在后台解析大文件，请使用桌面应用或拆分文件后导入");
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./importFileWorker.ts", import.meta.url), { type: "module" });
    let source: ImportSource | undefined;
    const cleanup = () => {
      worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null;
      worker.terminate(); signal?.removeEventListener("abort", abort);
    };
    const abort = () => { cleanup(); reject(signal?.reason ?? new DOMException("已停止读取", "AbortError")); };
    worker.onmessage = (event: MessageEvent<ImportFileReply>) => {
      const { meta, chunk, done, error } = event.data;
      if (error) { cleanup(); reject(new Error(error)); return; }
      if (meta) source = meta;
      else if (source && chunk) { for (const row of chunk) source.rows.rows.push(row); }
      else if (source && done) { cleanup(); resolve(source); return; }
      else { cleanup(); reject(new Error("文件解析结果无效")); return; }
      try { worker.postMessage(null); } catch (e) { cleanup(); reject(e); }
    };
    worker.onerror = event => { event.preventDefault(); cleanup(); reject(new Error(event.message || "文件解析线程异常")); };
    worker.onmessageerror = () => { cleanup(); reject(new Error("文件解析结果无法读取，请重新选择文件")); };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    try { worker.postMessage(f); } catch (error) { cleanup(); reject(error); }
  });
}
