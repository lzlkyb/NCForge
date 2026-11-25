import { useSyncExternalStore } from "react";
import { invoke } from "./tauri";
import type { ProjectMember } from "./appConfig";

/**
 * 工程导入弹框（v2，2026-11-24 拍板：用户主动导入、零自动）。
 *
 * 入口分散在两处（树顶「更多」菜单、元数据 / 设置页的「工作区工程」管理卡），
 * 开关放模块级而不是页面 state：两处要开同一个弹框（同 `linkedDialog` 的理由）。
 * 快照是稳定引用：`useSyncExternalStore` 每次渲染都调 getSnapshot，返回新对象
 * 会触发无限重渲染（与 workspaceSession 同一口径）。
 */

/** 一条导入候选（弹框候选区；`imported` 让前端把已导入的置灰）。 */
export interface ProjectCandidate {
  name: string;
  path: string;
  imported: boolean;
}

/** 候选区：扫工作区目录里的工程目录（`.project` 判据 + 黑名单）。扫出来只是候选。 */
export const workspaceCandidates = () =>
  invoke<ProjectCandidate[]>("workspace_candidates", { root: null });

/**
 * 保存导入清单（**全量替换**语义）。返回落盘后的清单（去重、补名后的形态）。
 *
 * 校验在后端（`save_project_members`）：空路径报错、按工程根去重、name 空取目录名。
 */
export const saveProjectMembers = (members: ProjectMember[]) =>
  invoke<ProjectMember[]>("save_project_members", { members });

/** 「浏览…」：系统文件夹选择器，选任意目录做链接导入（允许工作区外）。取消返回 null。 */
export const pickProjectFolder = (title?: string, defaultPath?: string) =>
  invoke<string | null>("pick_folder", {
    title: title ?? null,
    default_path: defaultPath ?? null,
  });

interface ImportDialogState {
  open: boolean;
}

let state: ImportDialogState = { open: false };
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function openImportDialog(): void {
  if (state.open) return;
  state = { open: true };
  emit();
}

export function closeImportDialog(): void {
  if (!state.open) return;
  state = { open: false };
  emit();
}

export function useImportDialog(): ImportDialogState {
  return useSyncExternalStore(subscribe, () => state);
}

/** 路径键：Windows 大小写不敏感、分隔符混用也不该算两个工程（与后端去重同口径）。 */
export function memberKey(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}
