import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider, toast } from "../components/ui/toast";
import { OperationStatus } from "../components/ui/OperationStatus";
import { ServiceAlerts } from "../components/services/ServiceAlerts";
import { PatchDescription } from "../components/patch/PatchFormFields";
import { usePatchValidation } from "../hooks/usePatchValidation";
import { beginOperation } from "../lib/operations";
import type { ServerStatus } from "../lib/server";
import type { HotswapStatus } from "../lib/hotswap";
import { initializeAppearance } from "../lib/appearance";
import { initializeUiDensity } from "../lib/uiDensity";
import { initializeMotionPreference } from "../lib/motionPreference";
import { Button } from "../components/ui/button";
import "../index.css";
import "../interaction-refinements.css";
import "../appearance.css";
import "../forge-controls.css";
import "../services.css";
import "../patch.css";
import "../operation-feedback.css";
import "./ux-governance-preview.css";

// 仅内存夹具：没有后端 invoke，不会连接数据库、启动服务或出包。
initializeAppearance();initializeUiDensity();initializeMotionPreference();
document.documentElement.classList.add("forge-controls");
const server = {state:"running",projectRoot:"D:/NC/long-project-name-development",runId:"fixture",ncHome:"D:/NC65",portOwner:{name:"java.exe",pid:2026},portOwnedBySelf:false,port:8080} as unknown as ServerStatus;
const hotswap = {enabled:true,auto:true,agentOnline:true,agentAttached:true,stale:true,pending:0,pendingClasses:[],last:null,
  staleReport:{target:"server",state:"failed",atMs:1,requested:2,redefined:[],notLoaded:[],shadowed:[],code:"unsupported",message:"Class schema changed",elapsedMs:10,requestedNames:["nc.bs.inventory.InventoryCrossOrganizationAllocationService"]},
  client:{running:false,agentOnline:false,agentAttached:false,stale:false}} as HotswapStatus;
function App() {
  const [desc,setDesc]=useState(""),[dir,setDir]=useState(""),[selected,setSelected]=useState(false),[receipt,setReceipt]=useState("");
  const validation=usePatchValidation(desc,dir,selected?1:0),round=useRef(0);
  const notify=()=>{
    round.current++;
    for(let i=0;i<10;i++) toast.error("测试库连接中断，当前 SQL 已保留。请返回数据库页面重新连接。",{key:"fixture-db",event:{source:"db",object:"TEST_NC65",kind:"connect",round:round.current},raw:"Connection reset while reading TEST_NC65 / nc_inventory_cross_organization_allocation"});
  };
  return <main className="ux-fixture">
    <header><div><h1>NCForge · 提示与交互回归</h1><p>内存模拟数据，使用生产组件和样式。</p></div><OperationStatus/></header>
    <nav className="ux-actions" aria-label="外观测试"><Button variant="outline" onClick={()=>document.documentElement.classList.toggle("dark")}>切换明暗</Button>
      <label>密度 <select aria-label="界面密度" defaultValue="standard" onChange={e=>document.documentElement.dataset.uiDensity=e.target.value}><option value="compact">紧凑</option><option value="standard">标准</option><option value="comfortable">舒适</option></select></label>
      <label>材质 <select aria-label="界面材质" defaultValue="classic" onChange={e=>document.documentElement.dataset.uiStyle=e.target.value}><option value="classic">经典</option><option value="glass">玻璃</option></select></label></nav>
    <section><h2>通知与任务</h2><p>同一事件 10 次仅更新一张通知；收起后可从右上角任务入口查看历史。</p><div className="ux-actions"><Button onClick={notify}>重复事件 10 次</Button><Button variant="outline" onClick={()=>{for(let i=0;i<51;i++)toast.error("独立错误 "+i);}}>模拟 51 条错误</Button><Button variant="outline" onClick={()=>{const task=beginOperation({key:"fixture:"+Date.now(),label:"比较长名称表结构",scope:"TEST_NC65 / NC_INVENTORY_CROSS_ORGANIZATION_ALLOCATION",page:"db"});task?.finish("failed","读取数据字典超时。未执行任何 DDL，可重试。");}}>模拟失败任务</Button></div></section>
    <section className="sv-main"><h2>持续风险可以收起详情</h2><ServiceAlerts workspaceRoot="D:/NC/long-project-name-development" status={server} busy={false} hotswap={hotswap} onKill={()=>setReceipt("模拟：打开结束进程确认")} onRestart={()=>setReceipt("模拟：打开重启服务确认")} onNavigate={()=>setReceipt("模拟：返回来源")}/></section>
    <section className="ux-patch"><h2>补丁表单就地校验</h2><PatchDescription value={desc} onChange={setDesc} error={validation.errors.desc} inputRef={validation.descRef}/>
      <label>输出目录<input aria-label="输出目录" ref={validation.dirRef} value={dir} onChange={e=>setDir(e.target.value)} aria-invalid={!!validation.errors.dir || undefined} aria-describedby={validation.errors.dir?"fixture-dir-error":undefined}/></label>
      {validation.errors.dir && <p id="fixture-dir-error" role="alert" className="pk-field-error">{validation.errors.dir}</p>}
      <div ref={validation.filesRef} tabIndex={-1} aria-label="补丁文件清单" aria-describedby={validation.errors.files?"fixture-files-error":undefined}><label><input type="checkbox" checked={selected} onChange={e=>setSelected(e.target.checked)}/> InventoryCrossOrganizationAllocationService.java</label></div>
      {validation.errors.files && <p id="fixture-files-error" role="alert" className="pk-field-error">{validation.errors.files}</p>}
      <Button onClick={()=>{if(validation.validate())setReceipt("模拟：校验通过，下一步打开确认");}}>校验并继续</Button>
    </section><p role="status">{receipt}</p>
  </main>;
}
createRoot(document.getElementById("root")!).render(<ToastProvider><App/></ToastProvider>);
