import { beforeEach, expect, it, vi } from "vitest";
import type { QueryClient } from "@tanstack/react-query";
import type { HotswapReport } from "./hotswap";
const h=vi.hoisted(()=>({listeners:new Map<string,(data:unknown)=>void>(),error:vi.fn(),dismiss:vi.fn(),breakpoints:vi.fn(async()=>0),watchpoints:vi.fn(async()=>{})}));
vi.mock("./tauri",()=>({invoke:vi.fn(),listen:vi.fn(async(name:string,callback:(data:unknown)=>void)=>{h.listeners.set(name,callback);return ()=>{};})}));
vi.mock("../components/ui/toast",()=>({toast:{error:h.error,dismiss:h.dismiss}}));
vi.mock("./debugSync",()=>({reinstallBreakpoints:h.breakpoints}));
vi.mock("./watchpointSync",()=>({reinstallWatchpoints:h.watchpoints}));
vi.mock("./servicePanel",()=>({requestServiceRestart:vi.fn()}));
beforeEach(()=>{vi.resetModules();vi.clearAllMocks();h.listeners.clear();});
const report=(target:"server"|"client",atMs:number,state:"failed"|"ok"="failed"):HotswapReport=>({target,atMs,state,requested:1,redefined:state==="ok"?[{name:"Demo",loader:"app"}]:[],notLoaded:[],shadowed:[],code:"unsupported",message:"error",elapsedMs:5,requestedNames:["Demo"]});
it("重复和迟到报告不再主动打扰；独立JVM/新轮次分别保留，恢复后收回",async()=>{
  const {startHotswapEvents}=await import("./hotswap");
  startHotswapEvents({invalidateQueries:vi.fn()} as unknown as QueryClient);
  const emit=h.listeners.get("hotswap-result")!;
  for(let i=0;i<10;i++) emit(report("server",1));
  expect(h.error).toHaveBeenCalledOnce();
  emit(report("client",1));expect(h.error).toHaveBeenCalledTimes(2);
  emit(report("server",2));expect(h.error).toHaveBeenCalledTimes(3);
  emit(report("server",3,"ok"));emit(report("server",2));
  expect(h.error).toHaveBeenCalledTimes(3);
  expect(h.breakpoints).toHaveBeenCalledOnce();
  expect(h.dismiss).toHaveBeenLastCalledWith("hotswap-failed-server",{resolved:true});
});
it("打开详情只收起浮层，不把失败标为解决",async()=>{
  const {dismissHotswapFailure}=await import("./hotswap");dismissHotswapFailure("client",false);
  expect(h.dismiss).toHaveBeenCalledWith("hotswap-failed-client",{resolved:false});
});
