import { useState } from "react";
import { useToastHistory } from "./toastHistory";
import { copyText } from "../../lib/utils";
import { Button } from "./button";
import { Icon } from "./icon";
import { variantIcons } from "./toastModel";

const statusText = { active: "未收起", dismissed: "已收起", resolved: "已解决" };
export function NotificationHistory() {
  const { records, overflow, dismiss, dismissAll, clearHistory } = useToastHistory();
  const [receipt, setReceipt] = useState<{id:number;ok:boolean}|null>(null);
  return <>
    <div className="op-history-tools">
      <p className="op-note">最近 50 条 · 关闭浮层不会删除记录</p>
      <div className="op-actions">
        <Button size="sm" variant="ghost" disabled={!records.some(t=>t.status==="active")} onClick={dismissAll}>收起全部浮层</Button>
        <Button size="sm" variant="ghost" disabled={!records.some(t=>t.status!=="active")} onClick={clearHistory}>清除已收起</Button>
      </div>
      {overflow>0 && <p className="op-note">另有 {overflow} 条通知超出保留上限</p>}
    </div>
    {!records.length && <p className="op-empty">暂无通知。操作产生的提示会保留在这里。</p>}
    <div className="op-list" aria-label="通知记录">{[...records].reverse().map(t=><article key={t.id} className="op-row op-notification" data-variant={t.variant}>
      <div className="op-title"><strong><Icon name={variantIcons[t.variant]} size={16} aria-hidden="true"/>{t.message}</strong><span>{statusText[t.status]}</span></div>
      <p className="op-note">{new Date(t.createdAt).toLocaleTimeString("zh-CN",{hour:"2-digit",minute:"2-digit"})}{t.count>1 && (" · 重复 "+t.count+" 次")}</p>
      {t.raw && t.raw!==t.message && <details className="ui-toast-details"><summary>技术详情</summary><pre>{t.raw}</pre></details>}
      <div className="op-actions">
        <Button size="sm" variant="ghost" onClick={()=>void copyText(t.raw?t.message+"\n--- raw ---\n"+t.raw:t.message,()=>setReceipt({id:t.id,ok:true}),()=>setReceipt({id:t.id,ok:false}))}>{t.variant==="error"?"复制错误信息":"复制通知"}</Button>
        {t.status==="active" && <Button size="sm" variant="ghost" onClick={()=>dismiss(t.id)}>收起浮层</Button>}
        {receipt?.id===t.id && <span className="op-note" role="status">{receipt.ok?"已复制":"剪贴板不可用，可选中文字复制"}</span>}
      </div>
    </article>)}</div>
  </>;
}
