import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// `run` 用 `unknown` 占位：执行身份在 X1 之后只有这一个字段，测试只关心它有无，
// 但字面量里必须先声明，否则 `mocks.tab.run` 在 tsc 眼里不存在。
const mocks=vi.hoisted(()=>({tab:{id:"t",kind:"sql",title:"SQL 1",connId:"c",slot:"7",run:undefined as unknown,results:[] as unknown[]},ensure:vi.fn(),exec:vi.fn(),cancel:vi.fn(),activate:vi.fn(),patch:vi.fn(),batch:vi.fn(),
  // 分组执行会先要一个结果标识（`runStatements` 预分配），mock 里给个简单序号就行
  newResultId:(()=>{let n=0;return ()=>"res"+(n++);})()}));
vi.mock("./dbApi",async importOriginal=>({...await importOriginal<typeof import("./dbApi")>(),dbApi:{cancel:mocks.cancel,execScript:mocks.batch}}));
vi.mock("./dbStore",()=>({tabOf:()=>mocks.tab,activateTab:mocks.activate,sqlTabOf:()=>mocks.tab,isRunning:(t:{run?:unknown}|null|undefined)=>!!t?.run,connOf:()=>({name:"测试连接",env:"test",source:"manual",url:"jdbc:test",user:"NC",engine:"java",propDs:null}),rtOf:()=>({currentSchema:"SCHEMA_A"}),patchTab:(_id:string,patch:Record<string,unknown>)=>{Object.assign(mocks.tab,patch);mocks.patch(patch);},execOne:mocks.exec,newResultId:mocks.newResultId,setTxNotice:vi.fn(),appendOutput:vi.fn(),loadMeta:vi.fn()}));
vi.mock("./dbConfirm",()=>({ensureConnected:mocks.ensure,confirmProdWrite:vi.fn(async()=>true),ask:vi.fn(async()=>true)}));
vi.mock("./sqlModels",()=>({disposeSqlModel:vi.fn()}));
vi.mock("../components/ui/toast",()=>({toast:vi.fn()}));
import { runStatements } from "./dbActions";
import { cancelOperation, clearCompletedOperations, getOperations, revealOperation } from "./operations";
const latest=()=>getOperations().slice(-1)[0];
const success={id:"r",kind:"rows",rows:[],columns:[],hasMore:false,ms:1,updateCount:-1,index:1,sql:"sensitive SQL"};
beforeEach(()=>{mocks.batch.mockReset().mockResolvedValue({results:[],outputs:[],executed:0});Object.assign(mocks.tab,{run:undefined,connId:"c",slot:"7",results:[]});mocks.ensure.mockReset().mockResolvedValue(true);mocks.exec.mockReset().mockImplementation(async(_t:string,sql:string)=>({...success,id:sql,sql}));mocks.cancel.mockReset().mockResolvedValue(undefined);mocks.patch.mockClear();clearCompletedOperations();});
afterEach(()=>{expect(getOperations().filter(o=>!o.endedAt)).toHaveLength(0);});
describe("数据库用户任务反馈",()=>{
  it("查询首条失败保留旧结果及可查看的错误回执", async () => {
    const previous = { ...success, id: "previous", rows: [[1]] };
    mocks.tab.results = [previous];
    mocks.exec.mockResolvedValueOnce({ ...success, kind: "error", error: "ORA-00942" });
    await runStatements("t", [{ text: "select * from missing", startLine: 1 }]);
    expect(mocks.tab.results).toEqual([previous, expect.objectContaining({ kind: "error", error: "ORA-00942" })]);
    expect(latest().state).toBe("failed");
  });
  it("脚本每 16 条预取一批，且 execOne 拿到的正是那一批里预分配的结果标识",async()=>{
    // 两边的标识必须同一个：引擎按它命名游标，`execOne` 用它注册「加载更多」。
    // 对不上不会报错，只会让分页悄悄失效——所以这里逐条比对。
    const stmts=Array.from({length:20},(_,i)=>({text:`insert into t values (${i})`,startLine:i+1}));
    await runStatements("t",stmts);
    expect(mocks.batch).toHaveBeenCalledTimes(2);
    const firstBatch=mocks.batch.mock.calls[0][1].map((s:{resultId:string})=>s.resultId);
    const secondBatch=mocks.batch.mock.calls[1][1].map((s:{resultId:string})=>s.resultId);
    expect(firstBatch).toHaveLength(16);
    expect(secondBatch).toHaveLength(4);
    const preset=mocks.exec.mock.calls.map(c=>c[7]);
    expect(preset.slice(0,16)).toEqual(firstBatch);
    expect(preset.slice(16)).toEqual(secondBatch);
    // 策略：默认「出错即停」原样传下去
    expect(mocks.batch.mock.calls[0][5]).toBe("stop");
  });

  it("带绑定参数（网格写回）不走批量：那条路的 SQL 是现拼的绑定形态",async()=>{
    await runStatements("t",[{text:"update t set v = ?",startLine:1}],{bindings:[{sql:"update t set v = :1",params:[]}]});
    expect(mocks.batch).not.toHaveBeenCalled();
  });
  it("每 N 条提交时不预取：整批会在引擎里一口气跑完，提交点会被整体推后",async()=>{
    const stmts=Array.from({length:20},(_,i)=>({text:`insert into t values (${i})`,startLine:i+1}));
    await runStatements("t",stmts,{commitEvery:5});
    expect(mocks.batch).not.toHaveBeenCalled();
    expect(mocks.exec).toHaveBeenCalled();
  });
  it("停止时把引擎已经跑完的预取结果记进回执，不把它们当没执行",async()=>{
    const stmts=Array.from({length:3},(_,i)=>({text:`insert into t values (${i})`,startLine:i+1}));
    // 引擎在批量循环里已经跑完 3 条，前端还停在第 1 条等待整批回包
    mocks.batch.mockResolvedValueOnce({results:[success,success,success],outputs:[],executed:3});
    let finish!:(r:typeof success)=>void;
    mocks.exec.mockReturnValueOnce(new Promise(r=>{finish=r;}));
    const run=runStatements("t",stmts);
    await vi.waitFor(()=>expect(mocks.exec).toHaveBeenCalledOnce());
    await cancelOperation(latest().id);
    finish(success);
    const out=await run;
    expect(out.stoppedByUser).toBe(true);
    // 三条都已经落库：继续消费预取结果，且不再为它们发新命令
    expect(out.done).toBe(3);
    expect(mocks.exec).toHaveBeenCalledTimes(3);
    expect(mocks.batch).toHaveBeenCalledTimes(1);
  });
  it("连接等待期间重复执行只处理一次，失败以数量汇总且不复制 SQL",async()=>{
    let ready!:(v:boolean)=>void;mocks.ensure.mockReturnValue(new Promise<boolean>(r=>{ready=r;}));
    mocks.exec.mockResolvedValueOnce({...success}).mockResolvedValueOnce({...success,id:"r2",kind:"error",error:"secret password : bind-value"});
    const stmts=[{text:"select secret",startLine:1},{text:"select password",startLine:2}];
    const first=runStatements("t",stmts);await runStatements("t",stmts);expect(mocks.ensure).toHaveBeenCalledTimes(1);
    ready(true);const out=await first;expect(mocks.exec).toHaveBeenCalledTimes(2);expect(out.failures).toHaveLength(1);
    expect(mocks.exec.mock.calls[0][3]).toMatchObject({connId:"c",schema:"SCHEMA_A",sql:stmts[0].text,target:stmts[0]});
    expect(Object.isFrozen(mocks.exec.mock.calls[0][3])).toBe(true);
    expect(latest().state).toBe("failed");expect(latest().progress).toEqual({done:2,total:2});
    expect(JSON.stringify(latest())).not.toMatch(/secret|password|bind-value/);expect(latest().scope).toContain("独立会话 7");
    revealOperation(latest().id);expect(mocks.activate).toHaveBeenCalledWith("t");
  });
  it("取消请求不提前结束，真实取消返回后即使忽略错误也不执行下一条",async()=>{
    let finish!:(r:typeof success & {cancelled:boolean;error:string})=>void;
    mocks.exec.mockReturnValue(new Promise(r=>{finish=r;}));
    const run=runStatements("t",[{text:"select 1",startLine:1},{text:"select 2",startLine:2}],{ignoreErrors:true});
    await vi.waitFor(() => expect(mocks.exec).toHaveBeenCalledOnce());await cancelOperation(latest().id);
    expect(mocks.cancel).toHaveBeenCalledWith("c","7");expect(latest().state).toBe("cancelling");expect(mocks.tab.run).toBeTruthy();
    finish({...success,kind:"error",cancelled:true,error:"ORA-01013"});await run;
    expect(latest().state).toBe("cancelled");expect(mocks.exec).toHaveBeenCalledTimes(1);expect(mocks.tab.run).toBeUndefined();
  });
  it("连接选择已经改变时旧执行请求不运行新连接上的 SQL",async()=>{
    let ready!:(v:boolean)=>void;mocks.ensure.mockReturnValue(new Promise<boolean>(r=>{ready=r;}));
    const run=runStatements("t",[{text:"select 1",startLine:1}]);mocks.tab.connId="other";ready(true);await run;
    expect(mocks.exec).not.toHaveBeenCalled();expect(latest().state).toBe("cancelled");
  });
  it("会话断线时保留已显示结果，并阻止脚本继续发送下一条", async () => {
    const previous = { ...success, id: "previous", rows: [[1]] };
    mocks.tab.results = [previous];
    mocks.exec.mockResolvedValueOnce({
      ...success, kind: "error", errorCode: "session-lost", error: "数据库会话已断开",
    });
    await runStatements("t", [{ text: "update t set v = 1", startLine: 1 }, { text: "commit", startLine: 2 }], { ignoreErrors: true });
    expect(mocks.exec).toHaveBeenCalledTimes(1);
    expect(mocks.tab.results).toEqual([previous, expect.objectContaining({ errorCode: "session-lost" })]);
  });
  it("连接尚在等待时请求停止，连接完成后不再发送 SQL",async()=>{
    let ready!:(v:boolean)=>void;mocks.ensure.mockReturnValue(new Promise<boolean>(r=>{ready=r;}));
    const run=runStatements("t",[{text:"select 1",startLine:1}]);await cancelOperation(latest().id);
    expect(latest().state).toBe("cancelling");expect(mocks.cancel).not.toHaveBeenCalled();
    ready(true);const out=await run;expect(out.stoppedByUser).toBe(true);expect(mocks.exec).not.toHaveBeenCalled();expect(latest().state).toBe("cancelled");
  });
  it("意外失败也释放运行态并保持安全摘要",async()=>{
    mocks.exec.mockRejectedValue(new Error("secret SQL"));
    await expect(runStatements("t",[{text:"select 1",startLine:1}])).rejects.toThrow("secret SQL");
    expect(mocks.tab.run).toBeUndefined();expect(latest().state).toBe("failed");expect(JSON.stringify(latest())).not.toContain("secret");
  });
});
