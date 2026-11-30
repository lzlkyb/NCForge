import { thousands } from "../../lib/db";
import { ResultPageSize } from "./ResultPageSize";

/** Pagination describes the displayed page, including while the next page is still loading. */
export function TableDataFooter({ rows, elapsedMs, related, pageNumber, pageSize, pageSizeDisabled, onPageSize, complete, previousDisabled, nextDisabled, onPrevious, onNext, hint }: {
  rows:number; elapsedMs:number; related:boolean; pageNumber:number; complete:boolean; previousDisabled:boolean; nextDisabled:boolean;
  pageSize:number; pageSizeDisabled:boolean; onPageSize:(size:number)=>void;
  onPrevious:()=>void; onNext:()=>void; hint:string;
}) {
  return <div className="dbx-rfoot dbx-table-page-foot" title={hint}>
    <strong>{related ? "本页匹配" : "已加载"} {thousands(rows)} 行</strong>
    <span>{thousands(elapsedMs)} ms</span>
    <span className="dbx-completeness" data-partial={!complete || undefined}>{complete ? "完整结果" : "当前页数据"}</span>
    <button type="button" className="dbx-lk" disabled={previousDisabled} onClick={onPrevious}>上一页</button>
    <span>第 {pageNumber} 页</span>
    <button type="button" className="dbx-lk" disabled={nextDisabled} onClick={onNext}>下一页</button>
    <ResultPageSize size={pageSize} label="每页" disabled={pageSizeDisabled} onChange={onPageSize} />
    <span className="dbx-sp" />
    <span className="dbx-table-page-hint">{hint}</span>
  </div>;
}
