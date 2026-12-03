import { useSessionStore } from "../lib/sessionStore";
import { useWorkspaceSelector } from "../lib/workspaceSession";
import { editLaunch, launchEditStore, type LaunchEdit } from "../lib/launchEditSession";
import type { LaunchConfig, LaunchKind } from "../lib/launchConfigs";

/**
 * 「本次启动」的生效值 = 临时编辑 > 选中配置 > 默认。
 *
 * 三层而不是两层：配置里存的是「这条起法一贯怎么起」，而临时编辑解决「就这一把
 * 换个工程 / 加个 -D 试试」。两者都缺时回落到默认（工程 = 会话根、不加参数、不编译），
 * 也就是本次改动之前的全部行为。
 */
export function useLaunchEdit(kind: Extract<LaunchKind, "middleware" | "client">, selected: LaunchConfig | null) {
  const edit = useSessionStore(launchEditStore)[kind];
  const sessionRoot = useWorkspaceSelector((s) => s.root);
  const t = selected?.target;
  const baseProject = t && (t.kind === "middleware" || t.kind === "client") ? t.projectRoot : null;
  const baseVmExtra = t?.kind === "middleware" ? t.vmExtra : [];
  const baseCompile = t?.kind === "middleware" || t?.kind === "client" ? t.compileBeforeStart : false;

  const projectRoot = edit.projectRoot !== undefined ? edit.projectRoot : baseProject;
  return {
    /** `null` = 跟随会话根（后端取 `cfg.workspace_root`，旧行为）。 */
    projectRoot,
    vmExtra: edit.vmExtra ?? baseVmExtra ?? [],
    compileBeforeStart: edit.compileBeforeStart ?? baseCompile,
    /**
     * 选择器里显示的工程：没指定就是会话根。
     *
     * Eclipse 的 Project 字段没有「不选」这一档，所以下拉默认项显示具体工程名、
     * 背后仍是 `projectRoot = null`——行为和以前一样，说法对得上。
     */
    effectiveProject: projectRoot ?? sessionRoot ?? null,
    sessionRoot: sessionRoot ?? null,
    edit: (patch: LaunchEdit) => editLaunch(kind, patch),
  };
}
