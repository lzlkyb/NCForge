//! 只读预览命令：把工作区里的文件读成可预览的内容，或交给系统默认程序打开。
//!
//! 从 `workspace_cmds` 拆出来是体量原因（那边已顶到 600 行线）：这里只有「解析路径 +
//! 转发 + 放进阻塞线程」，与写操作、对话框那几组命令没有共享状态。
//!
//! 权限口径与 `workspace_cmds` 完全一致：路径先过 `resolve_in_workspace`（工作区工程
//! 清单白名单），前端传 `..` 或结构上越界的路径会被拒绝。

use std::sync::Arc;

use crate::app_error::AppError;
use crate::security::path::display_path;
use crate::state::AppState;
use crate::workspace;

use super::workspace_cmds::resolve_in_workspace;

#[tauri::command]
pub async fn fs_read_file_preview(
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
) -> Result<workspace::FilePreview, AppError> {
    let file = resolve_in_workspace(&state, &path)
        .await
        .map_err(|e| AppError::input("workspace.previewPath", e))?;
    tauri::async_runtime::spawn_blocking(move || workspace::read_file_preview(&file))
        .await
        .map_err(|e| AppError::internal("workspace.previewTask", e.to_string()))?
        .map_err(|e| AppError::env("workspace.previewRead", e))
}

#[tauri::command]
pub async fn fs_open_file_preview(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
) -> Result<(), AppError> {
    use tauri_plugin_opener::OpenerExt;

    let target = resolve_in_workspace(&state, &path)
        .await
        .map_err(|e| AppError::input("workspace.previewPath", e))?;
    tauri::async_runtime::spawn_blocking(move || {
        if target.is_dir() || (target.is_file() && workspace::can_open_preview_externally(&target))
        {
            app.opener().open_path(display_path(&target), None::<&str>)
        } else {
            app.opener().reveal_item_in_dir(&target)
        }
        .map_err(|e| AppError::env("workspace.previewOpen", format!("打开文件位置失败：{e}")))
    })
    .await
    .map_err(|e| AppError::internal("workspace.previewTask", e.to_string()))?
}
