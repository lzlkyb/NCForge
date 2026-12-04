// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useForceUpdate } from "./useForceUpdate";

const state=vi.hoisted(()=>({hidden:false,invoke:vi.fn()}));
vi.mock("../lib/appVisibility",()=>({useAppHidden:()=>state.hidden}));
vi.mock("../lib/tauri",()=>({invoke:state.invoke}));
(globalThis as unknown as {IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
let root:Root,host:HTMLDivElement;
function Probe(){useForceUpdate();return null;}
const render=()=>act(async()=>root.render(<Probe/>));
beforeEach(()=>{
  vi.useFakeTimers();vi.setSystemTime(100_000);state.hidden=false;
  state.invoke.mockReset().mockResolvedValue({mandatory:false,currentVersion:"0.7.0"});
  host=document.createElement("div");document.body.append(host);root=createRoot(host);
});
afterEach(async()=>{await act(async()=>root.unmount());expect(vi.getTimerCount()).toBe(0);host.remove();vi.useRealTimers();});

it("隐藏窗口停止周期请求，恢复时按最小间隔补查一次",async()=>{
  await render();expect(state.invoke).toHaveBeenCalledTimes(1);
  await act(async()=>vi.advanceTimersByTime(5*60_000));expect(state.invoke).toHaveBeenCalledTimes(2);
  state.hidden=true;await render();expect(vi.getTimerCount()).toBe(0);
  await act(async()=>vi.advanceTimersByTime(15*60_000));expect(state.invoke).toHaveBeenCalledTimes(2);
  state.hidden=false;await render();expect(state.invoke).toHaveBeenCalledTimes(3);
  state.hidden=true;await render();state.hidden=false;await render();
  expect(state.invoke).toHaveBeenCalledTimes(3);
});

it("初始不可见时不拉取策略，显示后立即首次读取",async()=>{
  state.hidden=true;await render();expect(state.invoke).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  state.hidden=false;await render();expect(state.invoke).toHaveBeenCalledTimes(1);
});

it("请求仍在执行时恢复与周期刷新都不重复发起",async()=>{
  let resolve!:(value:unknown)=>void;
  state.invoke.mockImplementation(()=>new Promise(yes=>{resolve=yes;}));
  await render();state.hidden=true;await render();
  await act(async()=>vi.advanceTimersByTime(60_000));
  state.hidden=false;await render();
  await act(async()=>vi.advanceTimersByTime(5*60_000));
  expect(state.invoke).toHaveBeenCalledTimes(1);
  await act(async()=>resolve({mandatory:false,currentVersion:"0.7.0"}));
});
