import { describe, expect, it } from "vitest";
import {
  debugModeSessionStore,
  debugSelectionKey,
  resolveDebug,
  setDebugManual,
  type DebugManual,
} from "./debugModeSession";
import type { LaunchConfig } from "./launchConfigs";

const middlewareConfig = (id: string, debug: boolean): LaunchConfig =>
  ({ id, name: `中间件 ${id}`, target: { kind: "middleware", heapMb: null, hotwebs: null, debug, projectRoot: null, vmExtra: [], compileBeforeStart: false } });

const clientConfig = (id: string, debug: boolean): LaunchConfig =>
  ({ id, name: `客户端 ${id}`, target: { kind: "client", heapMb: null, debug, projectRoot: null, compileBeforeStart: false } });

const resolve = (config: LaunchConfig | null, manual: DebugManual | null, pref: boolean) =>
  resolveDebug("middleware", config, manual, pref);

describe("调试开关的生效解析", () => {
  it("没选配置 = 用户偏好", () => {
    expect(resolve(null, null, false)).toBe(false);
    expect(resolve(null, null, true)).toBe(true);
  });
  it("选中配置 = 配置的开关优先于偏好", () => {
    expect(resolve(middlewareConfig("lc-1", true), null, false)).toBe(true);
    expect(resolve(middlewareConfig("lc-1", false), null, true)).toBe(false);
  });
  it("配置类型不符（拿到别种目标的配置）= 当没选，回落偏好", () => {
    expect(resolve(clientConfig("lc-9", true), null, false)).toBe(false);
  });
  it("手动覆盖在同一个选中态内压过配置与偏好", () => {
    expect(resolve(middlewareConfig("lc-1", true), { key: "lc-1", value: false }, false)).toBe(false);
    expect(resolve(null, { key: "", value: true }, false)).toBe(true);
  });
  it("选中态一变，上一次的手动覆盖自动作废", () => {
    // 换了另一条配置：覆盖的 key 对不上，回到配置自己的开关
    expect(resolve(middlewareConfig("lc-2", false), { key: "lc-1", value: true }, false)).toBe(false);
    // 选回「默认」：key 从 "lc-1" 变 ""，同样作废
    expect(resolve(null, { key: "lc-1", value: true }, false)).toBe(false);
  });
});

describe("调试开关的会话临时覆盖", () => {
  it("按目标分槽记录，互不覆盖；选中态键取配置 id、默认取空串", () => {
    setDebugManual("middleware", "lc-1", true);
    setDebugManual("client", "", false);
    expect(debugModeSessionStore.get()).toEqual({ middleware: { key: "lc-1", value: true }, client: { key: "", value: false } });
    expect(debugSelectionKey(middlewareConfig("lc-1", true))).toBe("lc-1");
    expect(debugSelectionKey(null)).toBe("");
  });
  /*
   * 回归钉（P1-1）：旧实现把「选中的配置说要调试」同步进组件 state，切 tab 回来
   * 整棵卸载、state 重置为偏好值，而下拉还显示着「调试」配置——启动就不带 JDWP。
   * 现在覆盖与解析都在模块级 store + 纯函数里：重新挂载读到的就是同一份快照，
   * 没有任何「同步」步骤可丢。
   */
  it("模拟重挂：store 里的手动覆盖原样可见", () => {
    setDebugManual("middleware", "lc-1", false);
    const afterRemount = debugModeSessionStore.get().middleware;
    expect(resolve(middlewareConfig("lc-1", true), afterRemount, false)).toBe(false);
  });
});
