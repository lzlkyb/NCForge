import type { CSSProperties } from "react";
import type { ColumnMeta } from "../../lib/dbApi";
import type { SortState } from "../../lib/resultView";
import type { columnViewport, selectionBounds } from "../../lib/gridViewport";
import { gridSelectionHeading } from "../../lib/gridSelection";
import type { useResultGridNavigation } from "../../hooks/useResultGridNavigation";
import { Icon } from "../ui/icon";
import type { CellPos } from "./ResultGrid";
import type { GridCodec } from "../../lib/cellCodec";
import { resultKeyLabel, type ResultColumnKeys } from "../../lib/resultColumnKeys";

/**
 * 列头给约束标记的只有约 12px 见方，而钥匙/链接这类图形在 12px 下已经不可读：实测 12px 的墨量
 * 只有 20px 的 85%，着墨像素里 90% 是半透明 —— 圆环与杆之间的缝被抗锯齿抹平，钥匙读成「C」。
 * 这个尺寸的文字反而稳：两字母缩写在本字号下笔画完整。pgAdmin 的列头本来就用文字 `[PK]`。
 */
const keyBadges: Record<ResultColumnKeys["keys"][number]["kind"], string> =
  { P: "PK", R: "FK", U: "UQ", NC: "NC" };

/** Headers keep their visual and menu controls together while navigation owns the single keyboard tab stop. */
export function ResultGridHeader({columns,columnKeys,sort,zh,order,visible,viewport,bounds,total,rnW,cellStyle,navigation,onSel,onSort,onHeaderMenu,resize,fit,codec}: {
  columns:ColumnMeta[];sort:SortState|null;zh?:Record<string,string>;order:number[];visible:number[];
  columnKeys?: readonly (ResultColumnKeys | undefined)[];
  viewport:ReturnType<typeof columnViewport>;bounds:ReturnType<typeof selectionBounds>;total:number;rnW:number;
  cellStyle:(c:number)=>CSSProperties;navigation:ReturnType<typeof useResultGridNavigation>;
  onSel:(pos:CellPos,extend?:boolean)=>void;onSort:(c:number)=>void;onHeaderMenu?:(c:number,x:number,y:number)=>void;
  resize:(c:number,x:number)=>void;
  /** 双击分隔线：本列宽度贴到内容。 */
  fit:(c:number)=>void;
  /** 只用来标出「这列是编码数据」，开关在列头右键菜单里。 */
  codec?:GridCodec;
}) {
  const {headerRefs,headerCol,setHeaderCol,focusHeader,onHeaderKey}=navigation;
  const headerTabStop=viewport.some(c=>c.column===headerCol) ? headerCol : viewport[0]?.column;
  return <div className="dbx-ghead" style={{ width: total }} role="row" aria-rowindex={1}>
    <div className="dbx-gh rn" style={{ width: rnW }} role="columnheader" aria-colindex={1}>
      <button type="button" className="dbx-select-all" aria-label="全选结果" aria-keyshortcuts="Control+A Meta+A" title="全选当前筛选后已加载的数据 · Ctrl+A" disabled={!order.length || !visible.length} aria-pressed={!!bounds && bounds.rowStart === 0 && bounds.rowEnd === order.length - 1 && bounds.colStart === 0 && bounds.colEnd === visible.length - 1} onClick={navigation.selectAll}><Icon name="maximize" size={16} /></button>
    </div>
    {viewport.map(({column:k,index:vi,frozen}) => {
      const c = columns[k], columnKey = columnKeys?.[k];
      const roles = columnKey?.keys.map(resultKeyLabel) ?? [];
      const roleText = [columnKey?.source, ...roles].filter(Boolean).join("；");
      const kinds = columnKey ? [...new Set(columnKey.keys.map(key => key.kind))] : [];
      return (
      <div
        key={k}
        className="dbx-gh"
        data-has-menu={!!onHeaderMenu || undefined}
        data-frozen={frozen || undefined}
        data-range-heading={gridSelectionHeading(bounds,vi,"column")}
        style={cellStyle(k)}
        role="columnheader"
        aria-colindex={vi + 2}
        aria-sort={sort?.col === k ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
        title={[c.name.toLowerCase(), zh?.[c.name.toLowerCase()], c.type, roleText]
          .concat(codec?.encoded(k) ? (codec.active(k) ? "正在显示解码后的值 · 右键可恢复" : "检测到编码 · 右键可显示明文") : [])
          .filter(Boolean).join(" · ")}
        onKeyDown={e=>onHeaderKey(e,k)}
        onContextMenu={(e) => {
          if (!onHeaderMenu) return;
          e.preventDefault();
          headerRefs.current.get(k)?.focus({preventScroll:true});
          onHeaderMenu(k, e.clientX, e.clientY);
        }}
      >
        <button type="button" className="dbx-header-action" data-column={k}
          ref={node=>{if(node) headerRefs.current.set(k,node);else headerRefs.current.delete(k);}}
          tabIndex={headerTabStop===k ? 0 : -1} onFocus={()=>setHeaderCol(k)}
          aria-label={`${c.name}${zh?.[c.name.toLowerCase()] ? ` · ${zh[c.name.toLowerCase()]}` : ""}${roleText ? `，${roleText}` : ""}，本地排序，仅已加载行`}
          aria-keyshortcuts={onHeaderMenu ? "Enter Space Shift+F10" : "Enter Space"}
          title={[roleText, `Enter 排序已加载行；左右键换列；${onHeaderMenu ? "Shift+F10 打开列菜单；" : ""}下箭头返回数据`].filter(Boolean).join("\n")}
          onClick={e=>{if(e.shiftKey && order.length){onSel({r:order[0],c:k});onSel({r:order[order.length-1],c:k},true);}else onSort(k);}}>
          {kinds.length > 0 && <span className="dbx-column-keys" aria-hidden="true">
            {kinds.map(kind => <span key={kind} className="dbx-key-badge" data-key-kind={kind}>{keyBadges[kind]}</span>)}
          </span>}
          <span className="nm">{c.name.toLowerCase()}{codec?.encoded(k) && <i className="dbx-codec" data-on={codec.active(k) || undefined} aria-hidden="true" />}</span>
          <span className="so" aria-hidden="true"><Icon name="chevronDown" className={sort?.col === k && sort.dir === "asc" ? "dbx-chevron-up" : undefined} size={16} /></span>
          {/* 第二行：有中文名时「中文名 · 类型」，没有就只放类型。
              只放中文名的话，用户分不清 `NUMBER` 和 `VARCHAR2`（写 SQL 时要用），
              而类型只在 hover 的 title 里，摸不到。宽度不够时 CSS 会省略类型。 */}
          <span className="t">{zh?.[c.name.toLowerCase()] ? `${zh[c.name.toLowerCase()]} · ${c.type}` : c.type}</span>
        </button>
        {onHeaderMenu && <button type="button" className="dbx-header-menu" tabIndex={-1} aria-label={`${c.name} 列菜单`} aria-haspopup="menu" title="列菜单 · Shift+F10" onClick={()=>focusHeader(k,true)}><Icon name="more" size={16} /></button>}
        <span className="rz" title="拖动调整列宽 · 双击自适应" onClick={(e) => e.stopPropagation()} onDoubleClick={() => fit(k)} onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); resize(k, e.clientX); }} />
      </div>
    );})}
  </div>;
}
