// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, it, expect, vi } from "vitest";
import type { LaunchConfig } from "../../lib/launchConfigs";
import { LaunchConfigPicker } from "./LaunchConfigPicker";

const h = vi.hoisted(() => ({
  duplicate: vi.fn(),
  selected: { id: "lc-1", name: "日常", target: { kind: "middleware" as const, heapMb: 2048, hotwebs: null, debug: false, projectRoot: null, vmExtra: [], compileBeforeStart: false } },
}));
vi.mock("../../hooks/useLaunchConfigs", () => ({
  useLaunchConfigs: () => ({
    configs: [h.selected],
    selected: h.selected,
    stale: false,
    notes: [],
    select: vi.fn(),
    save: vi.fn(),
    duplicate: h.duplicate,
    remove: vi.fn(),
  }),
}));
// 默认名要拼 `<工程>_<Server>`，组件会读会话根（配置本身存工作区级，与它无关）
vi.mock("../../lib/workspaceSession", () => ({
  useWorkspaceSelector: (selector: (s: { root: string; activePath: null }) => unknown) =>
    selector({ root: "D:\\work\\aier\\newar", activePath: null }),
}));
vi.mock("../ui/toast", () => ({ toast: vi.fn() }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); h.duplicate.mockReset(); });

const snapshot: LaunchConfig = { id: "", name: "", target: { kind: "middleware", heapMb: 4096, hotwebs: null, debug: false, projectRoot: null, vmExtra: [], compileBeforeStart: false } };
const copyButton = () => Array.from(host.querySelectorAll("button")).find(b => b.textContent === "复制") as HTMLButtonElement;

/*
 * 回归钉（上线就绪审计 P2-2）：复制没有命名弹窗可拦，原先连点两下就建出两份配置
 * （后端每次调用都真复制一条，选中项还被第二条顶掉）。三件套 = ref 单飞 + state
 * 禁用 + 按钮 disabled，缺任何一件都能被双击穿透。
 */
it("连点两下「复制」只建一份配置，在途期间按钮禁用", async () => {
  let release: (value: LaunchConfig) => void = () => {};
  h.duplicate.mockReturnValue(new Promise<LaunchConfig>(r => { release = r; }));
  await act(async () => { root.render(<LaunchConfigPicker kind="middleware" label="中间件" snapshot={snapshot} />); });
  const button = copyButton();
  await act(async () => { button.click(); button.click(); });
  expect(h.duplicate).toHaveBeenCalledTimes(1);
  expect(button.disabled).toBe(true); // 在途：禁掉第二个
  await act(async () => { release({ id: "lc-2", name: "日常 副本", target: h.selected.target }); });
  expect(h.duplicate).toHaveBeenCalledTimes(1);
  expect(button.disabled).toBe(false); // 兑完恢复
});
