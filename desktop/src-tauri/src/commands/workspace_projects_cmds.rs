//! 多工程导入面（v2，2026-11-24 拍板）：工程清单的读、候选扫描、全量保存。
//!
//! 从 `workspace_cmds.rs` 拆出（2026-11-25，Rust 体量红线）：那边是「工作区文件
//! 读写」的命令面，这边是「工作区里有哪些工程」的导入面，消费方也不同（导入弹框 /
//! 导入管理卡 vs 文件树/编辑器）。口径真源在 `crate::workspace_projects` 与
//! `docs/多工程-自有导入与全能力公民-方案-2026-11-24.md`。

use std::path::PathBuf;
use std::sync::Arc;

use crate::app_error::AppError;
use crate::eclipse_cp::LinkedProject;
use crate::state::AppState;

/// 树顶要显示的工程清单（v2：用户显式导入口径）。
///
/// 与 `tree_projects` 的区别是口径：那边是 `.classpath` 依赖闭包（`newar` 的
/// `.classpath` 一条 `/X` 引用都没有 ⇒ 闭包里只有它自己一行），这边是**用户在导入
/// 弹框里选过的工程**（`project_members`，2026-11-24 拍板：不自动扫目录、不读
/// Eclipse、不提示导入）。清单为 `None`（未初始化）时只有主工程兜底一行。
/// 🔴 v2 起没有「当前工程」身份：导入后所有工程同构，主工程不强制第一。
///
/// `root` 可传用来「预演」：与 `linked_projects` 同一个理由——切换工作区有代价
/// （jdt.ls 冷导 3~6 分钟），先看看那个工程下会列出什么再决定。
#[tauri::command]
pub async fn workspace_projects(
    state: tauri::State<'_, Arc<AppState>>,
    root: Option<String>,
) -> Result<Vec<LinkedProject>, AppError> {
    let cfg = state.config.read().await.clone();
    let primary = match root.map(|r| r.trim().to_string()).filter(|r| !r.is_empty()) {
        Some(r) => PathBuf::from(r),
        None => cfg
            .workspace_root
            .clone()
            .map(PathBuf::from)
            .ok_or_else(|| {
                AppError::input("workspace.noRoot", "尚未选择工作区目录")
                    .with_hint("先在顶栏选择工程目录，再打开资源树")
            })?,
    };
    if !primary.is_dir() {
        return Err(AppError::input(
            "workspace.rootMissing",
            format!("工作区目录不存在：{}", primary.display()),
        )
        .with_hint("确认目录仍然存在，或重新选择工程根"));
    }
    let working_set = cfg.project_working_set.clone();
    let members = cfg.project_members.clone();
    // 工作区目录（Eclipse 的 workspace）：清单未编辑过时，merge 用它做「自动全量」
    let workspace =
        crate::workspace_projects::workspace_dir_of(&primary, cfg.workspace_dir.as_deref());
    let overrides = crate::eclipse_cp::active_overrides(&cfg.linked_overrides);
    tauri::async_runtime::spawn_blocking(move || {
        crate::workspace_projects::merge(
            &primary,
            &overrides,
            members.as_deref(),
            working_set.as_deref(),
            workspace.as_deref(),
        )
    })
    .await
    .map_err(|e| AppError::internal("workspace.projectsFailed", format!("后台任务失败: {e}")))
}

/// 导入弹框的候选区：扫工作区目录里的工程目录（`.project` 判据 + 黑名单）。
///
/// 🔴 扫出来只是**候选**——用户不点就不进 `project_members`（v2：不自动导入）。
#[tauri::command]
pub async fn workspace_candidates(
    state: tauri::State<'_, Arc<AppState>>,
    root: Option<String>,
) -> Result<Vec<WorkspaceCandidate>, AppError> {
    let cfg = state.config.read().await.clone();
    let primary = match root.map(|r| r.trim().to_string()).filter(|r| !r.is_empty()) {
        Some(r) => PathBuf::from(r),
        None => cfg
            .workspace_root
            .clone()
            .map(PathBuf::from)
            .ok_or_else(|| {
                AppError::input("workspace.noRoot", "尚未选择工作区目录")
                    .with_hint("先在顶栏选择工程目录，再打开资源树")
            })?,
    };
    let configured = cfg.workspace_dir.clone();
    let members = cfg.project_members.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let workspace =
            crate::workspace_projects::workspace_dir_of(&primary, configured.as_deref());
        crate::workspace_projects::candidates(workspace.as_deref(), members.as_deref())
            .into_iter()
            .map(|c| WorkspaceCandidate {
                name: c.name,
                path: c.path,
                imported: c.imported,
            })
            .collect()
    })
    .await
    .map_err(|e| AppError::internal("workspace.candidatesFailed", format!("后台任务失败: {e}")))
}

/// 一条导入候选（弹框候选区；`imported` 让前端把已导入的置灰）。
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceCandidate {
    pub name: String,
    pub path: String,
    pub imported: bool,
}

/// 保存用户导入清单（**全量替换**语义，同 launch 配置的保存）。
///
/// 校验：`name` 空则取目录名；`path` trim 非空；按工程根去重（大小写不敏感）。
/// 目录暂时不存在也允许存（用户可能先建清单后拷工程）——`merge` 那边不占行，
/// 导入管理卡会标「目录已不存在」。
#[tauri::command]
pub async fn save_project_members(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    members: Vec<crate::config::ProjectMemberConfig>,
) -> Result<Vec<crate::config::ProjectMemberConfig>, AppError> {
    let mut cleaned: Vec<crate::config::ProjectMemberConfig> = Vec::new();
    for m in members {
        let path = m.path.trim().to_string();
        if path.is_empty() {
            return Err(AppError::input(
                "workspace.memberPathEmpty",
                "导入的工程路径不能为空",
            ));
        }
        if cleaned.iter().any(|k| {
            k.path
                .replace('\\', "/")
                .eq_ignore_ascii_case(&path.replace('\\', "/"))
        }) {
            continue;
        }
        let name = if m.name.trim().is_empty() {
            std::path::Path::new(&path)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| path.clone())
        } else {
            m.name.trim().to_string()
        };
        cleaned.push(crate::config::ProjectMemberConfig { name, path });
    }
    let saved = cleaned.clone();
    state
        .update_config(move |cfg| {
            cfg.project_members = Some(cleaned);
            Ok(())
        })
        .await
        .map_err(|e| AppError::internal("workspace.membersSaveFailed", e))?;
    // 导入清单变了：监听的根集合也要跟着换（新导入工程的 SVN 脏标记从此刻才有人记）。
    // 重启监听会把主根重新置「不可信」，下一轮版本控制页全量——导入是低频显式
    // 动作，这个代价换来的是新工程立刻进入增量轨道。
    let cfg = state.config.read().await.clone();
    if let Some(root) = cfg.workspace_root.clone() {
        let extras = super::workspace_cmds::linked_roots_except(&cfg, &root);
        super::workspace_cmds::restart_watcher(&app, state.inner(), &root, extras);
    }
    Ok(saved)
}
