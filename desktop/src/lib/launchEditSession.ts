import { createSessionStore } from "./sessionStore";

/**
 * 抽屉里对「本次启动」的临时编辑：启动工程 / 追加 `-D` / 启动前编译。
 *
 * 与 `launchSelectionStore` 分开：那个记「选中哪条配置」，这个记「在它之上又改了什么」。
 * 字段用 `undefined` 表示「没改过 ⇒ 跟随选中配置」；`projectRoot: null` 表示
 * 「显式回到当前工程」——配置里存了 EyePortal、这一把想用 newar 时也要能表达。
 *
 * **不写回 `launches.json`**：改配置要显式点「保存为配置」，与 Eclipse「改 Run
 * Configuration 要 Apply」同一道边界。随手点一下下拉就改掉同事那份配置，是比
 * 「不生效」更糟的意外。
 */
export interface LaunchEdit {
  projectRoot?: string | null;
  vmExtra?: string[];
  compileBeforeStart?: boolean;
}

export interface LaunchEditState {
  middleware: LaunchEdit;
  client: LaunchEdit;
}

export const launchEditStore = createSessionStore<LaunchEditState>({
  middleware: {},
  client: {},
});

export const editLaunch = (kind: keyof LaunchEditState, patch: LaunchEdit) => {
  const old = launchEditStore.get();
  launchEditStore.set({ ...old, [kind]: { ...old[kind], ...patch } });
};

/** 清掉临时编辑（切工作区、或选中配置换了一条时用不到——字段本身跟随配置）。 */
export const resetLaunchEdit = (kind: keyof LaunchEditState) => {
  launchEditStore.set({ ...launchEditStore.get(), [kind]: {} });
};
