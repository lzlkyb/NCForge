import { Button } from "../ui/button";
import { Icon } from "../ui/icon";
import { toast } from "../ui/toast";
import { useTransfers } from "../../hooks/useFtp";
import { releaseErrorText } from "../../lib/release";
import { ftpCancel, ftpClear, isFinished, transferText } from "../../lib/ftp";

/** 传输列表：每个选中项一行（文件夹算一行）。队列在后端，切页面、关窗重建都还在。 */
export function TransferList() {
  const items = useTransfers();
  if (!items.length) return null;
  const act = (fn: () => Promise<void>) => () => void fn().catch((e) => toast(releaseErrorText(e), "error"));
  return <div className="ftp-group">
    <div className="flex items-center justify-between pb-1"><b className="text-sm">传输</b>
      <div className="flex gap-1">
        <Button size="sm" variant="ghost" disabled={!items.some(isFinished)} onClick={act(ftpClear)}>清除已完成</Button>
        <Button size="sm" variant="outline" disabled={items.every(isFinished)} onClick={act(ftpCancel)}>全部取消</Button>
      </div>
    </div>
    <div className="max-h-[30vh] overflow-y-auto">
      {[...items].reverse().map((t) => {
        const pct = t.total ? Math.floor((t.sent / t.total) * 100) : 0;
        return <div key={t.id} className="ftp-transfer grid grid-cols-[20px_minmax(0,1fr)_minmax(0,36%)] items-center gap-2 border-t py-1.5 text-xs">
          <Icon name={t.direction === "up" ? "upload" : "download"} size={16} className="text-muted-foreground" />
          <span className="truncate" title={`${t.name} → ${t.server} ${t.toDir}`}>
            {t.name}{t.isDir ? `（文件夹${t.filesTotal ? `，${t.filesTotal} 个文件` : ""}）` : ""}
            <span className="text-muted-foreground"> → {t.direction === "up" ? `${t.server} ` : ""}{t.toDir}</span></span>
          <span className={`flex min-w-0 items-center gap-2 ${t.phase === "failed" ? "text-destructive-ink" : ""}`}>
            {t.phase === "running" && <span className="h-1.5 w-16 shrink-0 overflow-hidden rounded bg-muted">
              <span className="block h-full bg-primary" style={{ width: `${pct}%` }} /></span>}
            <span className="truncate" title={transferText(t)}>{transferText(t)}</span></span>
        </div>;
      })}
    </div>
  </div>;
}
