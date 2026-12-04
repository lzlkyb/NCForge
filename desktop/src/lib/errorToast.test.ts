import { expect, it, vi } from "vitest";
import { errorToast } from "./errorToast";
import { toast } from "../components/ui/toast";
vi.mock("../components/ui/toast",()=>({toast:vi.fn()}));
it("旧调用保留原始错误，元数据可透传事件身份和处理入口",()=>{
  const action={label:"返回来源",onClick:vi.fn()},event={source:"db",object:"test",kind:"query",round:2};
  errorToast("查询",new Error("network down"),"general",{key:"query:test",event,action});
  expect(toast).toHaveBeenLastCalledWith(expect.any(String),"error",expect.objectContaining({key:"query:test",event,action,raw:"network down"}));
  errorToast("读取",{raw:"ORIGINAL",message:"human"});
  expect(toast).toHaveBeenLastCalledWith(expect.any(String),"error",{raw:"ORIGINAL"});
});
