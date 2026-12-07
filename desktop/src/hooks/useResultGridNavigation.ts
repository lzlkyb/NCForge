import { useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type Ref, type RefObject } from "react";
import type { CellPos, ResultGridApi } from "../components/db/ResultGrid";
import { allResultSelection } from "../lib/gridSelection";

type GridFocus={kind:"header";c:number;menu?:boolean}|{kind:"cell";pos:CellPos;menu?:boolean};

/** Grid/header navigation shares one focus owner; reveal a virtual target before focusing or opening its menu. */
export function useResultGridNavigation({boxRef,sel,visible,order,reveal,onSel,onSort,onHeaderMenu,onCellMenu,editing,onOpen,onCopy,onPasteText,apiRef}: {
  boxRef:RefObject<HTMLDivElement>;sel:CellPos|null;visible:number[];order:number[];
  reveal:(c:number,rowIndex?:number)=>void;onSel:(pos:CellPos,extend?:boolean)=>void;onSort:(c:number)=>void;
  onHeaderMenu?:(c:number,x:number,y:number)=>void;onCellMenu?:(r:number,c:number,x:number,y:number)=>void;
  editing:boolean;onOpen:(pos:CellPos)=>void;onCopy:()=>void;apiRef?:Ref<ResultGridApi>;
  onPasteText?: (text: string) => boolean;
}) {
  const headerRefs=useRef(new Map<number,HTMLButtonElement>());
  const [headerCol,setHeaderCol]=useState(sel?.c ?? visible[0]);
  const [pendingFocus,setPendingFocus]=useState<GridFocus|null>(null);
  const selIndex=sel ? order.indexOf(sel.r) : -1;
  const selectAll = () => {
    const selection = allResultSelection(order, visible);
    if (!selection) return;
    onSel(selection.anchor); onSel(selection.end, true); boxRef.current?.focus({ preventScroll: true });
  };
  const focusCell=(pos:CellPos,menu=false)=>{
    const index=order.indexOf(pos.r);
    if(index<0 || !visible.includes(pos.c)) return;
    reveal(pos.c,index);setPendingFocus({kind:"cell",pos,menu});
  };
  const focusActive=()=>{
    if(sel && order.includes(sel.r) && visible.includes(sel.c)) focusCell(sel);
    else boxRef.current?.focus({preventScroll:true});
  };
  const focusHeader=(c:number|undefined,menu=false)=>{
    if(c===undefined || !visible.includes(c)) return;
    reveal(c);setHeaderCol(c);setPendingFocus({kind:"header",c,menu});
  };
  useImperativeHandle(apiRef,()=>({focusActive, editCell: onOpen, pasteText: onPasteText, goTo: (rowIndex, columnIndex) => {
    const r = order[rowIndex], c = visible[columnIndex];
    if (r === undefined || c === undefined) return;
    const pos = { r, c }; onSel(pos); focusCell(pos);
  }}));
  useLayoutEffect(()=>{
    if(!pendingFocus) return;
    const target=pendingFocus.kind==="header" ? headerRefs.current.get(pendingFocus.c)
      : boxRef.current?.querySelector<HTMLElement>(`[id$="-${pendingFocus.pos.r}-${pendingFocus.pos.c}"]`);
    setPendingFocus(null);
    if(!target) return;
    if(pendingFocus.kind==="header") {
      target.focus({preventScroll:true});
      if(pendingFocus.menu) {const rect=target.getBoundingClientRect();onHeaderMenu?.(pendingFocus.c,rect.left,rect.bottom);}
    } else {
      boxRef.current?.focus({preventScroll:true});
      if(pendingFocus.menu) {const rect=target.getBoundingClientRect();onCellMenu?.(pendingFocus.pos.r,pendingFocus.pos.c,rect.left,rect.bottom);}
    }
  },[pendingFocus,onHeaderMenu,onCellMenu,boxRef]);
  const move=(dr:number,dc:number,extend=false)=>{
    if(order.length===0 || visible.length===0) return;
    const i=Math.max(0,Math.min(order.length-1,(selIndex<0 ? 0 : selIndex)+dr));
    const ci=Math.max(0,Math.min(visible.length-1,Math.max(0,visible.indexOf(sel?.c ?? visible[0]))+dc));
    const c=visible[ci];onSel({r:order[i],c},extend);focusCell({r:order[i],c});
  };
  /** 一屏能显示多少行：按容器高度与实际行高算，别写死 20。 */
  const pageRows=()=>{
    const box=boxRef.current;
    const h=box?.clientHeight ?? 0;
    const rowH=box ? parseFloat(getComputedStyle(box).getPropertyValue("--dbx-row-h")) : 0;
    return rowH>0 && h>0 ? Math.max(1,Math.floor(h/rowH)-1) : 20;
  };
  const onKey=(e:KeyboardEvent)=>{
    const copyTarget = e.target === e.currentTarget || e.target instanceof HTMLElement && e.target.getAttribute("role") === "rowheader";
    if (!editing && copyTarget && sel && (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "c" && !window.getSelection()?.toString()) { e.preventDefault(); onCopy(); return; }
    // 输入框仍保留原生全选文本，网格和表头的 Ctrl+A 只选择这份结果。
    if (!editing && !e.altKey && !e.shiftKey && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a" &&
      !(e.target instanceof HTMLElement && e.target.closest('input,textarea,[contenteditable="true"]'))) {
      e.preventDefault(); e.stopPropagation(); selectAll(); return;
    }
    if(editing || e.target!==e.currentTarget) return;
    // Home/End（首列/末列）、Ctrl+Home/End（首行/末行）：表格的通用肌肉记忆
    if((e.key==="Home" || e.key==="End") && !e.altKey) {
      e.preventDefault();
      if(!order.length || !visible.length) return;
      const last=order[order.length-1];
      if(e.ctrlKey || e.metaKey) {
        const r=e.key==="Home" ? order[0] : last;
        const c=sel && visible.includes(sel.c) ? sel.c : visible[0];
        onSel({r,c},e.shiftKey);focusCell({r,c});
      } else {
        const c=e.key==="Home" ? visible[0] : visible[visible.length-1];
        const r=sel && order.includes(sel.r) ? sel.r : order[0];
        onSel({r,c},e.shiftKey);focusCell({r,c});
      }
      return;
    }
    const page=pageRows();
    const step:Record<string,[number,number]>={ArrowUp:[-1,0],ArrowDown:[1,0],ArrowLeft:[0,-1],ArrowRight:[0,1],PageUp:[-page,0],PageDown:[page,0]};
    if(e.key==="ArrowUp" && (e.altKey || selIndex<=0 && !e.shiftKey)) {e.preventDefault();focusHeader(sel?.c ?? visible[0]);}
    else if((e.key==="ContextMenu" || e.key==="F10" && e.shiftKey) && sel && onCellMenu) {e.preventDefault();focusCell(sel,true);}
    else if(step[e.key]) {e.preventDefault();move(...step[e.key],e.shiftKey);}
    else if(sel && (e.key==="Enter" || e.key==="F2")) {e.preventDefault();onOpen(sel);}
  };
  const onHeaderKey=(e:KeyboardEvent,c:number)=>{
    const index=visible.indexOf(c);
    const next=e.key==="Home" ? 0 : e.key==="End" ? visible.length-1
      : e.key==="ArrowLeft" ? Math.max(0,index-1) : e.key==="ArrowRight" ? Math.min(visible.length-1,index+1) : -1;
    if(next>=0) {e.preventDefault();e.stopPropagation();focusHeader(visible[next]);}
    else if(e.key==="Escape") {e.preventDefault();e.stopPropagation();focusActive();}
    else if(e.key==="ArrowDown") {
      e.preventDefault();e.stopPropagation();
      if(order.length) {const pos={r:sel && order.includes(sel.r) ? sel.r : order[0],c};onSel(pos);focusCell(pos);}
      else boxRef.current?.focus({preventScroll:true});
    } else if((e.key==="ContextMenu" || e.key==="F10" && e.shiftKey) && onHeaderMenu) {e.preventDefault();e.stopPropagation();focusHeader(c,true);}
    else if((e.key==="Enter" || e.key===" ") && e.target===headerRefs.current.get(c)) {e.preventDefault();e.stopPropagation();onSort(c);}
  };
  return {headerRefs,headerCol,setHeaderCol,focusHeader,onHeaderKey,onKey,selectAll};
}
