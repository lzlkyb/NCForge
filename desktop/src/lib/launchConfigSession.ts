import { createSessionStore } from "./sessionStore";
import { resetLaunchEdit } from "./launchEditSession";
import type { LaunchKind } from "./launchConfigs";

/**
 * 「当前选中哪条启动配置」的会话态（模块级，P2-9 store）。
 *
 * 为什么不能放组件 state：服务页按 tab 切换整棵卸载，选中态放组件里
 * 「切走再回来就丢」；而读这份选择的有三处——服务抽屉的启动按钮、底部
 * 「开始开发」流程、右侧 Java 运行面板。各放一份就会出现
 * 「抽屉里选了 8G、开发流程起的还是 4G」。
 *
 * 存的是配置 id，`null` = 「默认」（不覆盖任何启动参数）。id 解析成配置
 * 对象要配列表查询（`useLaunchConfigs`）：换工作区后 `launches.json` 换了，
 * 旧 id 在新列表里解析不到，回落默认——所以只在换工作区时整体清空
 * （见 `clearLaunchSelection`）。解析不到这件事本身不再静默：`useLaunchConfigs`
 * 与 `useDevelopmentFlow` 都会报 `stale`（配置被删、文件损坏）。
 */
export interface LaunchSelection {
  middleware: string | null;
  client: string | null;
  java: string | null;
}

export const launchSelectionStore = createSessionStore<LaunchSelection>({
  middleware: null,
  client: null,
  java: null,
});

export function selectLaunchConfig(kind: LaunchKind, id: string | null): void {
  launchSelectionStore.set(
    kind === "middleware" ? { middleware: id } : kind === "client" ? { client: id } : { java: id },
  );
  // 换一套起法时把「本次临时编辑」清掉：留着会出现「切到配置 B，启动工程还显示着
  // 在 A 下临时选的 EyePortal」——下拉说 B、实际起的是 A 的临时值。
  // 想让改动留下来就走「保存为配置」：那一步的 snapshot 存的就是生效值，
  // 存完再选中新配置，工程名显示不变（base 已经是它）。
  if (kind !== "java") resetLaunchEdit(kind);
}

/** 换工作区时调用：旧工程的配置 id 在新工程不存在，选择作废。 */
export function clearLaunchSelection(): void {
  launchSelectionStore.set({ middleware: null, client: null, java: null });
  resetLaunchEdit("middleware");
  resetLaunchEdit("client");
}
