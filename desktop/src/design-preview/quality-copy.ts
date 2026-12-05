// Preview-only copy changes preserve the production components and event handlers.
// Restore every text node and accessible label when switching back to the current UI.
export function previewScopedCopy() {
  const texts=new Map<Text,{from:string;to:string}>();
  const labels=new Map<Element,string|null>();
  const replace=(element:Element,from:string,to:string)=>{
    const text=Array.from(element.childNodes).find(node=>node.nodeType===Node.TEXT_NODE&&node.textContent?.trim()===from) as Text|undefined;
    if(text&&from!==to){texts.set(text,{from:text.data,to});text.data=to;}
  };
  const refresh=()=>{
    document.querySelectorAll('.dbx-execution-bar .dbx-session-trigger>span').forEach(span=>{
      const label=span.closest('button')?.getAttribute('title');
      if(label)replace(span,label,label.replace('独立会话','独立').replace('共享会话','共享').replace('手动提交','手动').replace('自动提交','自动'));
    });
    document.querySelectorAll('.dbx-execution-bar .dbx-connection-readonly>span').forEach(span=>{
      replace(span,'连接只读：','只读');
    });
    document.querySelectorAll('.dbx-obj-actions button[title="导出 INSERT 脚本"]').forEach(button=>{
      replace(button,'导出','表导出 INSERT');
    });
    document.querySelectorAll('.dbx-btn .dbx-transfer-action-label').forEach(span=>{
      if(!['导出…','结果导出…'].includes(span.textContent??''))return;
      replace(span,'导出…','结果导出…');
      const button=span.closest('button');
      if(button){if(!labels.has(button))labels.set(button,button.getAttribute('aria-label'));button.setAttribute('aria-label','结果导出');}
    });
  };
  refresh();
  const observer=new MutationObserver(refresh);
  observer.observe(document.getElementById('root')!,{childList:true,subtree:true,characterData:true});
  return ()=>{observer.disconnect();texts.forEach((value,node)=>{if(node.isConnected&&node.data===value.to)node.data=value.from;});labels.forEach((value,node)=>{if(value===null)node.removeAttribute('aria-label');else node.setAttribute('aria-label',value);});};
}
