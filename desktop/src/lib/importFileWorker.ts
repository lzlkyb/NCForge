import { parseImportTextFile } from "./importTextFile";
import type { ImportFileReply } from "./importFile";
let acknowledged: (() => void) | undefined;
const send = (reply: ImportFileReply) => new Promise<void>(resolve => { acknowledged = resolve; self.postMessage(reply); });
self.onmessage = async (event: MessageEvent<File | null>) => {
  if (acknowledged) { const resume = acknowledged; acknowledged = undefined; resume(); return; }
  if (!event.data) return;
  try {
    const source = await parseImportTextFile(event.data);
    await send({ meta: { ...source, rows: { ...source.rows, rows: [] } } });
    // Bound deserialization work on the UI thread and release acknowledged rows
    // instead of cloning the full 200k-row result in one message.
    for (let start = 0; start < source.rows.rows.length; start += 1000) {
      const end = Math.min(start + 1000, source.rows.rows.length);
      await send({ chunk: source.rows.rows.slice(start, end) });
      for (let i = start; i < end; i++) source.rows.rows[i].length = 0;
    }
    self.postMessage({ done: true } satisfies ImportFileReply);
  } catch (error) { self.postMessage({ error: error instanceof Error ? error.message : String(error) } satisfies ImportFileReply); }
};
