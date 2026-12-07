// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { GridEdit } from "./ResultGrid";
import type { Cell, ColumnInfo, TableInfo } from "../../lib/dbApi";
const mocks=vi.hoisted(()=>({invoke:vi.fn(),confirm:vi.fn(),ask:vi.fn()}));
vi.mock("../../lib/tauri",()=>({invoke:mocks.invoke}));
vi.mock("../../lib/dbConfirm",()=>({confirmProdWrite:mocks.confirm,ask:mocks.ask}));
vi.mock("./ResultTable",()=>({ResultTable:({edit,rows,originalRows,tools,foot,changeReview,tableTransfer}:{edit?:GridEdit;rows:Cell[][];originalRows?:Cell[][];tools:ReactNode|((edit?:GridEdit)=>ReactNode);foot:ReactNode;tableTransfer?:TableTransfer;changeReview?:(locate:()=>void)=>ReactNode})=><>{tableTransfer && <TableTransferActions {...tableTransfer} />}<output data-query-original={JSON.stringify(originalRows)}>{JSON.stringify(rows)}</output><output data-can-edit-memo="1">{String(edit?.canEdit?.(2,0))}</output><button onClick={()=>edit?.onEdit(0,1,"new-A")}>edit A</button><button onClick={()=>edit?.onEdit(1,1,"new-B")}>edit B</button><button onClick={()=>edit?.onEdit(2,0,"900")}>fill draft id</button><button onClick={()=>edit?.onEdit(2,1,"new-row")}>fill draft code</button><button onClick={()=>edit?.onDeleteRow?.(0)}>delete row 0</button><button onClick={()=>edit?.onEdit(0,2,"new-memo")}>edit memo</button>{typeof tools==="function"?tools(edit):tools}{changeReview?.(()=>{})}{foot}</>}));
import { TableTransferActions, type TableTransfer } from "./TableTransferActions";
import { TableData } from "./TableData";
import { __resetDbForTest, claimCursor, connect, setConns, type TableTab } from "../../lib/dbStore";
import { DEFAULT_DB_PAGE_SIZE } from "../../lib/dbPageSize";
import { cancelOperation, getOperations } from "../../lib/operations";
(globalThis as unknown as {IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
const cols:ColumnInfo[]=[{name:"ID",type:"NUMBER",size:0,zh:null,full:"NUMBER",pk:true,nullable:false,default:null,comment:null},{name:"CODE",type:"VARCHAR2",size:0,zh:null,full:"VARCHAR2",pk:false,nullable:true,default:null,comment:null}];
const tab:TableTab={kind:"table",id:"t",connId:"c",table:"TEST",sub:"data"};
const tx={autoCommit:false,statements:0,rows:0,since:0};
let root:Root, host:HTMLDivElement;
const button=(text:string)=>{const buttons=[...host.querySelectorAll<HTMLButtonElement>("button")];return (buttons.find(b=>b.textContent===text) ?? buttons.find(b=>b.textContent?.includes(text)))!;};
beforeEach(async()=>{
 localStorage.clear();sessionStorage.clear();mocks.invoke.mockReset();mocks.confirm.mockResolvedValue(true);mocks.ask.mockResolvedValue(true);__resetDbForTest();
 mocks.invoke.mockImplementation((cmd:string,args:Record<string,unknown>)=>{
  if(cmd==="db_connect") return Promise.resolve({url:"jdbc:oracle:thin:@host:1521/test",user:"u",autoCommit:false});
  if(cmd==="db_read_only") return Promise.resolve({readOnly:false,tx});
  if(cmd==="db_meta") return Promise.resolve(args.kind==="tables"?{tables:[] as TableInfo[]}:{names:{}});
  if(cmd==="db_exec_bound") {
   const sql=String(args.sql);if(sql.startsWith("update")||sql.startsWith("insert")||sql.startsWith("delete")) {const params=args.params as Cell[];return Promise.resolve({kind:"update",updateCount:sql.startsWith("update")&&params[0]!=="new-A"?0:1,tx:{...tx,statements:1,rows:1},ms:1});}
   return Promise.resolve({kind:"rows",columns:cols,rows:sql.startsWith("select * from TEST where")?[[2,"changed-by-other"]]:[[1,"old-A"],[2,"old-B"]],hasMore:false,tx,ms:1});
  }
  return Promise.resolve(null);
 });
 setConns([{id:"c",name:"Test",env:"test",source:"manual",url:"jdbc:oracle:thin:@host:1521/test",user:"u",propDs:null,autoCommit:false,note:"",hasPassword:false,engine:"rust"}]);
 await connect("c");host=document.createElement("div");document.body.append(host);root=createRoot(host);await act(async()=>root.render(<TableData tab={tab} cols={cols} isView={false} zh={{}}/>));
});
afterEach(()=>{act(()=>root.unmount());host.remove();});
it("first-read failure shows retry instead of an endless loading placeholder",async()=>{
 const base=mocks.invoke.getMockImplementation()!;
 mocks.invoke.mockImplementation((cmd:string,args:Record<string,unknown>)=>cmd==="db_exec_bound" ? Promise.reject(new Error("ORA-00942: missing table")) : base(cmd,args));
 await act(async()=>{root.unmount();root=createRoot(host);root.render(<TableData tab={tab} cols={cols} isView={false} zh={{}}/>);});
 expect(host.querySelector(".dbx-err")).not.toBeNull();
 expect(host.querySelector(".dbq-wait")).toBeNull();
 expect(host.textContent).not.toContain("读取中");
 mocks.invoke.mockImplementation(base);
 await act(async()=>button("重试").click());
 expect(host.querySelector("output")?.textContent).toContain("old-A");
 expect(host.querySelector(".dbx-err")).toBeNull();
});
it("does not cancel a primary session now owned by another view",async()=>{
 const base=mocks.invoke.getMockImplementation()!;
 let release!:(value:unknown)=>void;
 mocks.invoke.mockImplementation((cmd:string,args:Record<string,unknown>)=>cmd==="db_exec_bound" ? new Promise(resolve=>{release=resolve;}) : base(cmd,args));
 await act(async()=>button("查询").click());
 claimCursor("c",null,"other-view");
 await act(async()=>host.querySelector<HTMLButtonElement>(".dbq-stop")!.click());
 expect(mocks.invoke.mock.calls.filter(([cmd])=>cmd==="db_cancel")).toHaveLength(0);
 expect(host.querySelector(".dbx-query-status")?.getAttribute("title")).toContain("停止请求失败");
 await act(async()=>release({kind:"rows",columns:cols,rows:[[1,"old-A"]],hasMore:false,tx,ms:1}));
});
it("remounting a running table assigns a distinct task and makes the old stop target harmless",async()=>{
 const base=mocks.invoke.getMockImplementation()!;
 const releases:((value:unknown)=>void)[]=[];
 mocks.invoke.mockImplementation((cmd:string,args:Record<string,unknown>)=>cmd==="db_exec_bound" ? new Promise(resolve=>releases.push(resolve)) : base(cmd,args));
 await act(async()=>button("查询").click());
 const oldTask=getOperations().slice(-1)[0];
 await act(async()=>{root.unmount();root=createRoot(host);root.render(<TableData tab={tab} cols={cols} isView={false} zh={{}}/>);});
 try {
   expect(releases).toHaveLength(2);
   expect(host.querySelector(".dbq-stop")).not.toBeNull();
   await act(async()=>cancelOperation(oldTask.id));
   expect(mocks.invoke.mock.calls.filter(([cmd])=>cmd==="db_cancel")).toHaveLength(0);
 } finally {
   await act(async()=>releases.forEach(release=>release({kind:"rows",columns:cols,rows:[[1,"old-A"]],hasMore:false,tx,ms:1})));
 }
});
it("failed refresh retains the previous rows and stops showing a loading state",async()=>{
 const base=mocks.invoke.getMockImplementation()!;
 mocks.invoke.mockImplementation((cmd:string,args:Record<string,unknown>)=>cmd==="db_exec_bound" ? Promise.reject(new Error("ORA-00942: missing table")) : base(cmd,args));
 await act(async()=>button("查询").click());
 expect(host.querySelector("output")?.textContent).toContain("old-A");
 expect(host.querySelector(".dbx-err")?.textContent).toBeTruthy();
 expect(host.textContent).not.toContain("读取中");
 expect(host.querySelector(".dbq-track[data-running]")).toBeNull();
});
it("confirmed table-query cancellation retains rows and reports stopped instead of failed",async()=>{
 const base=mocks.invoke.getMockImplementation()!;
 mocks.invoke.mockImplementation((cmd:string,args:Record<string,unknown>)=>cmd==="db_exec_bound" ? Promise.reject(new Error("ORA-01013: user requested cancel")) : base(cmd,args));
 await act(async()=>button("查询").click());
 expect(host.querySelector("output")?.textContent).toContain("old-A");
 expect(host.querySelector(".dbx-query-status")?.textContent).toContain("执行已停止");
 expect(host.querySelector(".dbx-err")).toBeNull();
});
it("查询重建网格时保留整表条件输入和焦点，可以连续按 Enter 查询", async () => {
 act(()=>host.querySelector<HTMLButtonElement>('[aria-label="整表条件"]')!.click());
 act(()=>button("手写 WHERE").click());
 const input=host.querySelector<HTMLInputElement>(".dbx-condition label input")!;
 act(()=>{input.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(input,"CODE = 'A'");input.dispatchEvent(new Event("input",{bubbles:true}));});
 const calls=()=>mocks.invoke.mock.calls.filter(([cmd])=>cmd==="db_exec_bound").length;
 const initial=calls();
 for(let i=1;i<=2;i++){
  await act(async()=>input.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true})));
  expect(calls()).toBe(initial+i);
  expect(host.querySelector(".dbx-condition label input")).toBe(input);
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("CODE = 'A'");
 }
});
it("stops on concurrent changes, shows current values and never retries already written rows",async()=>{
 act(()=>button("edit A").click());act(()=>button("edit B").click());act(()=>button("复核并写回").click());
 expect(button("写回 2 行").disabled).toBe(false);
 await act(async()=>button("写回 2 行").click());
 expect(host.textContent).toContain("原值校验未通过");expect(host.textContent).toContain("changed-by-other");expect(host.textContent).toContain("new-A");
 const updates=()=>mocks.invoke.mock.calls.filter(([cmd,args])=>cmd==="db_exec_bound" && String(args.sql).startsWith("update"));
 expect(updates()).toHaveLength(2);expect((updates()[0][1].params as unknown[])).toEqual(["new-A",{number:"1"},"old-A"]);
 await act(async()=>button("写回 1 行").click());expect(updates()).toHaveLength(3);expect(updates()[2][1].params[0]).toBe("new-B");
});
it("部分写回更新显示基线时保留查询原值快照",async()=>{
 act(()=>button("edit A").click());act(()=>button("edit B").click());act(()=>button("复核并写回").click());
 await act(async()=>button("写回 2 行").click());
 const output=host.querySelector("output")!;
 expect(JSON.parse(output.textContent!)[0]).toEqual([1,"new-A"]);
 expect(JSON.parse(output.getAttribute("data-query-original")!)[0]).toEqual([1,"old-A"]);
});
it("does not edit or write when the backend reports query-only mode",async()=>{
 await act(async()=>window.dispatchEvent(new CustomEvent("ncforge-db-readonly",{detail:{id:"c",readOnly:true}})));
 act(()=>button("edit A").click());expect(button("写回")).toBeUndefined();expect(mocks.invoke.mock.calls.filter(([cmd,args])=>cmd==="db_exec_bound" && String(args.sql).startsWith("update"))).toHaveLength(0);
});
it("restores saved bound conditions on reopening and issues real refresh for identical criteria",async()=>{
 localStorage.setItem("ncforge-db-filter:c:test",JSON.stringify({conditions:[{column:"CODE",op:"eq",value:"O'Brien",end:""}],join:"and",sort:"",descending:false}));
 await act(async()=>root.unmount());root=createRoot(host);await act(async()=>root.render(<TableData tab={tab} cols={cols} isView={false} zh={{}}/>));
 const queryCalls=()=>mocks.invoke.mock.calls.filter(([cmd,args])=>cmd==="db_exec_bound" && String(args.sql).startsWith("select"));
 expect(queryCalls()[queryCalls().length-1][1].params).toEqual(["O'Brien"]);expect(queryCalls()[queryCalls().length-1][1].sql).not.toContain("O'Brien");
 const count=queryCalls().length;await act(async()=>button("查询").click());expect(queryCalls().length).toBe(count+1);
});
it("uses bound primary-key seeks for next and previous pages and restores ascending display",async()=>{
 const base=mocks.invoke.getMockImplementation()!;
 mocks.invoke.mockImplementation((cmd:string,args:Record<string,unknown>)=>{
  if(cmd!=="db_exec_bound") return base(cmd,args);
  const sql=String(args.sql).toLowerCase(), descending=sql.includes("id desc");
  const start=sql.includes("id > ?")?DEFAULT_DB_PAGE_SIZE+1:1;
  const rows=Array.from({length:DEFAULT_DB_PAGE_SIZE+1},(_,i)=>[descending?DEFAULT_DB_PAGE_SIZE-i:start+i,"value"]);
  return Promise.resolve({kind:"rows",columns:cols,rows,hasMore:true,tx,ms:1});
 });
 await act(async()=>button("查询").click());
 await act(async()=>button("下一页").click());
 const calls=()=>mocks.invoke.mock.calls.filter(([cmd])=>cmd==="db_exec_bound");
 expect(calls()[calls().length-1][1].sql.toLowerCase()).toContain("id > ?");
 expect(calls()[calls().length-1][1].params).toEqual([{number:String(DEFAULT_DB_PAGE_SIZE)}]);
 await act(async()=>button("上一页").click());
 expect(calls()[calls().length-1][1].sql.toLowerCase()).toContain("id < ?");
 expect(JSON.parse(host.querySelector("output")!.textContent!)[0]).toEqual([1,"value"]);
});
it("keeps loaded counts visible and never calls the final page a complete table result",async()=>{
 expect(host.querySelector(".dbx-rfoot")?.textContent).toContain("已加载 2 行");
 expect(host.querySelector(".dbx-completeness")?.textContent).toBe("完整结果");
 const base=mocks.invoke.getMockImplementation()!;
 mocks.invoke.mockImplementation((cmd:string,args:Record<string,unknown>)=>{
  if(cmd!=="db_exec_bound") return base(cmd,args);
  const next=String(args.sql).toLowerCase().includes("id > ?");
  return Promise.resolve({kind:"rows",columns:cols,rows:next ? [[DEFAULT_DB_PAGE_SIZE+1,"last"]] : Array.from({length:DEFAULT_DB_PAGE_SIZE+1},(_,i)=>[i+1,"value"]),hasMore:!next,tx,ms:1});
 });
 await act(async()=>button("查询").click());
 expect(host.querySelector(".dbx-rfoot")?.textContent).toContain("已加载 500 行");
 expect(host.querySelector(".dbx-completeness")?.hasAttribute("data-partial")).toBe(true);
 await act(async()=>button("下一页").click());
 expect(host.querySelector(".dbx-rfoot")?.textContent).toContain("已加载 1 行");
 expect(host.querySelector(".dbx-rfoot")?.textContent).toContain("第 2 页");
 expect(host.querySelector(".dbx-completeness")?.textContent).toBe("当前页数据");
 expect(button("下一页").disabled).toBe(true);
});
it("changes page size through real query limits, preserves drafts on cancel, and restores the saved size", async () => {
 const latest = () => mocks.invoke.mock.calls.filter(([cmd])=>cmd==="db_exec_bound").pop()![1];
 const select = () => host.querySelector<HTMLSelectElement>('select[aria-label="每页行数"]')!;
 const resize = async (size: string) => act(async () => {
   select().value = size;
   select().dispatchEvent(new Event("change", { bubbles: true }));
 });
 expect(select().value).toBe("500");
 expect(latest().maxRows).toBe(501);
 act(()=>button("edit A").click());
 mocks.ask.mockResolvedValueOnce(false);
 await resize("100");
 expect(latest().maxRows).toBe(501);
 expect(select().value).toBe("500");
 expect(button("复核并写回").disabled).toBe(false);
 await resize("100");
 expect(latest().maxRows).toBe(101);
 expect(latest().sql).toContain("rownum <= 101");
 expect(latest().sql).toContain("RN__ > 0");
 await act(async()=>root.unmount());root=createRoot(host);
 await act(async()=>root.render(<TableData tab={tab} cols={cols} isView={false} zh={{}}/>));
 expect(select().value).toBe("100");
 expect(latest().maxRows).toBe(101);
});
it("shows changed source identity beside retained table rows and blocks writing them to another account",async()=>{
 act(()=>button("edit A").click());act(()=>button("复核并写回").click());
 await act(async()=>setConns([{id:"c",name:"Test",env:"test",source:"manual",url:"jdbc:oracle:thin:@host:1521/test",user:"other",propDs:null,autoCommit:false,note:"",hasPassword:false,engine:"rust"}]));
 expect(host.querySelector(".dbx-result-context-note")?.textContent).toContain("连接目标已变化");
 expect(host.querySelector("output")?.textContent).toContain("old-A");
 await act(async()=>button("写回 1 行").click());
 expect(mocks.invoke.mock.calls.filter(([cmd,args])=>cmd==="db_exec_bound" && String(args.sql).startsWith("update"))).toHaveLength(0);
});
it("adds rows as insert and deletes rows as delete, running delete before insert",async()=>{
 act(()=>button("delete row 0").click());
 act(()=>button("新增行").click());
 act(()=>button("fill draft id").click());act(()=>button("fill draft code").click());
 act(()=>button("复核并写回").click());
  expect(host.textContent).toContain("仅本地草稿 · 2 行");
 expect(button("写回 2 行").disabled).toBe(false);
 await act(async()=>button("写回 2 行").click());
 const writes=mocks.invoke.mock.calls.map(([,args])=>String(args?.sql ?? "")).filter(sql=>/^(delete|insert)/.test(sql));
 expect(writes[0]).toBe("delete from TEST where ID = :1");
 expect(writes[1]).toBe("insert into TEST (ID, CODE) values (:1, :2)");
});

it("blocks writing a new row when a non-null column without default is empty",async()=>{
 act(()=>button("新增行").click());
 act(()=>button("fill draft code").click());
 act(()=>button("复核并写回").click());
 await act(async()=>button("写回 1 行").click());
 expect(mocks.invoke.mock.calls.filter(([,args])=>String(args?.sql ?? "").startsWith("insert"))).toHaveLength(0);
 // 被本地必填校验拦下：一条 insert 都没发，待写回清单保持原样。
 expect(button("写回 1 行")).toBeTruthy();
});

it("treats truncated CLOB cells as uneditable and never writes the preview back",async()=>{
 const preview=`{"k":"${"x".repeat(10)}"} …（共 20000 个字符，只显示前 8192，点「加载完整值」查看）`;
 const memoCols:ColumnInfo[]=[...cols,{name:"MEMO",type:"CLOB",size:0,zh:null,full:"CLOB",pk:false,nullable:true,default:null,comment:null}];
 const memoMeta=[{name:"ID",type:"NUMBER",precision:0,scale:0},{name:"CODE",type:"VARCHAR2",precision:0,scale:0},{name:"MEMO",type:"CLOB",precision:0,scale:0}];
 const base=mocks.invoke.getMockImplementation()!;
 mocks.invoke.mockImplementation((cmd:string,args:Record<string,unknown>)=>{
  if(cmd!=="db_exec_bound" || !String(args.sql).startsWith("select")) return base(cmd,args);
  return Promise.resolve({kind:"rows",columns:memoMeta,rows:[[1,"old-A",preview]],hasMore:false,tx,ms:1});
 });
 await act(async()=>root.unmount());root=createRoot(host);await act(async()=>root.render(<TableData tab={tab} cols={memoCols} isView={false} zh={{}}/>));
 // 真实网格先问 canEdit：预览格（只有前 8K）不能编辑。
 expect(host.querySelector("[data-can-edit-memo]")?.textContent).toBe("false");
 expect(host.textContent).toContain("old-A");
 // 即使漏进一条预览格改动，也只显示原因并跳过它，绝不能把截断内容当新值写回。
 act(()=>button("edit memo").click());
 expect(host.querySelector("[role=alert]")?.textContent).toContain("大文本预览");
 const save=button("写回 1 行"); if(save) await act(async()=>save.click());
 expect(mocks.invoke.mock.calls.filter(([cmd,args])=>cmd==="db_exec_bound" && String(args.sql).startsWith("update"))).toHaveLength(0);
});

it("数据页常驻导入按钮：空表也渲染，schema 错配时禁用并说明原因",async()=>{
 const onImport=vi.fn();
 await act(async()=>root.unmount());root=createRoot(host);await act(async()=>root.render(<TableData tab={tab} cols={cols} isView={false} zh={{}} onImport={onImport}/>));
 // 筛选栏不依赖查询结果：没查过表也要能点到导入。
 expect(button("导入").disabled).toBe(false);
 act(()=>button("导入").click());expect(onImport).toHaveBeenCalledOnce();
 await act(async()=>root.unmount());root=createRoot(host);await act(async()=>root.render(<TableData tab={tab} cols={cols} isView={false} zh={{}} onImport={onImport} importBlocked="此表页属于 A，当前默认 schema 已是 B：导入按当前 schema 取表结构，已停用"/>));
 expect(button("导入").disabled).toBe(true);
 expect(button("导入").title).toContain("已停用");
 act(()=>button("导入").click());expect(onImport).toHaveBeenCalledOnce();
});
