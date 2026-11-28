// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useProjectSwitch } from "./useProjectSwitch";
import { clearCompletedOperations, getOperations } from "../lib/operations";
const h=vi.hoisted(()=>({ensure:vi.fn(),apply:vi.fn(),toast:vi.fn(),open:vi.fn(),reqOpen:vi.fn()}));
vi.mock("../lib/terminatePreflight",()=>({ensureFilesSaved:h.ensure}));
vi.mock("../lib/switchWorkspace",()=>({applyWorkspace:h.apply}));
vi.mock("../components/ui/toast",()=>({toast:h.toast}));
vi.mock("../lib/openFileRequest",()=>({requestOpenFile:h.reqOpen}));
(globalThis as unknown as {IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
let api:ReturnType<typeof useProjectSwitch>,root:Root,host:HTMLDivElement;
function Harness(){api=useProjectSwitch({root:"C:\\old",projects:[{name:"other",root:"C:\\other",origin:"member",depth:0,exported:false,classDirs:[],disabled:false,hasClasspath:true}],queryClient:new QueryClient(),setRoot:vi.fn(),openFile:h.open});return null;}
beforeEach(()=>{vi.clearAllMocks();clearCompletedOperations();h.ensure.mockResolvedValue(true);h.apply.mockResolvedValue("C:\\new");host=document.createElement("div");document.body.append(host);root=createRoot(host);act(()=>root.render(<Harness/>));});
afterEach(()=>{act(()=>root.unmount());host.remove();});
describe("工程切换等待",()=>{
  it("保存确认阶段已同步锁定其它入口，只有一次实际切换",async()=>{
    let resolve!:(x:boolean)=>void;h.ensure.mockReturnValue(new Promise(yes=>{resolve=yes;}));let first!:Promise<string|null>,second!:Promise<string|null>;
    act(()=>{first=api.applyRoot("C:\\new");second=api.applyRoot("C:\\other");});expect(h.ensure).toHaveBeenCalledOnce();expect(await second).toContain("正在切换");
    await act(async()=>{resolve(true);await first;});expect(h.apply).toHaveBeenCalledOnce();expect(getOperations()[0].detail).toContain("代码智能");
  });
  it("用户取消保留当前工程，后端异常结束失败",async()=>{
    h.ensure.mockResolvedValueOnce(false);await act(async()=>{await api.applyRoot("C:\\new");});expect(h.apply).not.toHaveBeenCalled();expect(getOperations()[0].state).toBe("cancelled");
    h.apply.mockRejectedValueOnce(Error("目录不存在"));await act(async()=>{await api.applyRoot("C:\\missing");});expect(getOperations()[1].state).toBe("failed");
  });
  /**
   * 文件树每点一个文件就是一条新页签。
   *
   * 之前这里走的是 `preview: true`（VS Code 的预览语义）：新文件会顶掉上一个没固定的
   * 预览页签，用户看到的是「刚打开的文件被替换掉了」。产品口径是「一次一个页签」，
   * 别再把 preview 加回来。
   */
  it("文件树打开的文件各占一个页签，不顶替上一个",async()=>{
    await act(async()=>{api.openPath("C:\\old\\a.java");api.openPath("C:\\old\\b.java");});
    expect(h.open.mock.calls).toEqual([["C:\\old\\a.java"],["C:\\old\\b.java"]]);
  });
  /**
   * v2：跨工程打开不切工作区、不弹框——同一条管道直接开（没有「当前工程」身份，
   * 主工程根内与别的工作区工程只差内部通道）。别工程的路径经请求通道交给文件页
   * 消费（行号 / 列号一起带上）；切工作区那条路只留给「最近工作区」这些换目录的入口。
   */
  it("别工程的文件直接打开：不切工作区、不弹框，行号一起走请求管道",async()=>{
    await act(async()=>{api.openPath("C:\\other\\x.java",{line:7,column:3});});
    expect(h.apply).not.toHaveBeenCalled();
    expect(h.toast).not.toHaveBeenCalled();
    expect(h.reqOpen).toHaveBeenCalledWith({path:"C:\\other\\x.java",line:7,column:3});
  });
  it("选到工作区目录时提示后端自动挑中的子工程",async()=>{
    h.apply.mockResolvedValueOnce("C:\\ws\\newar");
    await act(async()=>{await api.applyRoot("C:\\ws");});
    expect(h.toast).toHaveBeenCalledWith(expect.stringContaining("已自动打开工程"), "info");
  });
  it("不在任何显示工程里的路径仍然只提示，不硬开",async()=>{
    await act(async()=>{api.openPath("C:\\elsewhere\\y.java");});
    expect(h.reqOpen).not.toHaveBeenCalled();
    expect(h.open).not.toHaveBeenCalled();
    expect(h.toast).toHaveBeenCalled();
  });
});
