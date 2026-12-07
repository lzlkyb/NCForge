import { useEffect, useState } from 'react';
import { ContextMenu } from '../components/workspace/ContextMenu';
import { Icon } from '../components/ui/icon';

/** Keep the real layout handlers; only the prototype replaces the three permanent buttons. */
export function CompactSqlLayout({ toolbar }: { toolbar: HTMLElement }) {
  const [menu,setMenu]=useState<{x:number;y:number;anchorTop:number}|null>(null);
  const [mode,setMode]=useState('分屏');
  useEffect(()=>{
    const sync=()=>setMode(toolbar.querySelector('.dbx-layout-switch [aria-pressed=true]')?.textContent??'分屏');
    sync();
    const observer=new MutationObserver(sync);
    observer.observe(toolbar,{subtree:true,attributes:true,attributeFilter:['aria-pressed']});
    return()=>observer.disconnect();
  },[toolbar]);
  if (toolbar.querySelector(".dbx-layout-menu")) return null;
  return <div className="quality-sql-layout">
    <button type="button" className="dbx-btn ghost" aria-label={`SQL 布局：${mode}`} title={`SQL 布局：${mode}`} aria-haspopup="menu" aria-expanded={!!menu} onClick={event=>{
      const r=event.currentTarget.getBoundingClientRect();setMenu({x:r.left,y:r.bottom+4,anchorTop:r.top-4});
    }}><Icon name="panel" size={16}/><span>{mode}</span><Icon name="chevronDown" size={16}/></button>
    {menu&&<ContextMenu {...menu} onClose={()=>setMenu(null)} items={['编辑','分屏','结果'].map(label=>({
      label:label==='编辑'?'专注编辑器':label==='结果'?'专注结果':'编辑与结果分屏',checked:mode===label,
      onSelect:()=>Array.from(toolbar.querySelectorAll<HTMLButtonElement>('.dbx-layout-switch button')).find(button=>button.textContent===label)?.click(),
    }))}/>}
  </div>;
}
