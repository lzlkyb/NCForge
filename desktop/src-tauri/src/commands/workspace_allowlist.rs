//! 工作区工程的读 / 写白名单。
//!
//! 从 `workspace_cmds` 拆出来：那边已经顶到 Rust 600 行门禁，而这份清单是
//! **独立关注点**——文件树、manifest 读取、库文件阅读三处都要同一份口径。

use std::path::PathBuf;

use crate::security::path::display_path;
use crate::state::AppState;

/// 除主根以外的已导入工程根（给文件监听的额外监听目标用）。
pub fn linked_roots_except(cfg: &crate::config::AppConfig, primary: &str) -> Vec<PathBuf> {
    let norm = |s: &str| s.replace('\\', "/").trim_end_matches('/').to_lowercase();
    let want = norm(primary);
    match crate::commands::svn_cmds::roots_of(cfg) {
        Ok(roots) => roots
            .into_iter()
            .filter(|r| norm(&display_path(r)) != want)
            .collect(),
        Err(_) => Vec::new(),
    }
}

/// 工作区工程的读 / 写白名单：当前工作区 + **工作区工程清单**里各工程的根。
///
/// 文件树把工作区里的工程并排显示：展开其它工程要能列目录，同级工程的目录也要能
/// 新建 / 改名 / 删除（设计稿 v4——浏览不等于能改，已改为「工作区内即可改」）。
///
/// 口径与树顶显示集合同一份（`workspace_projects::merge`）：闭包 + 用户导入清单
/// （v2，2026-11-24）。这里**不套 working set**——它只决定树上显不显示一行，而
/// 白名单要盖住「藏了但标签还开着」的工程，否则切一下 working set 就读不了已打开的文件。
///
/// `pub(crate)`：`nc_manifest_cmds` 取每个工程根的 manifest.xml、`library_cmds`
/// 数各工程的库文件、`workspace_cmds` 的读写路径解析，用的都是同一份白名单，
/// 不能再自己拼一遍（两处规则迟早走偏）。
/// 白名单口径的同步核心（吃 `cfg`）。
///
/// 与 [`allowed_project_roots`] 同一份规则，拆出来给两种调用方：
/// - 「已在阻塞线程里」的（svn / 编译的路径解析）——再包一层 async 是白等；
/// - 单测——口径必须有能直接构造 `cfg` 的入口，否则只能整AppState。
///
/// 主工程目录不在盘上时只回主工程原值：白名单要盖住「刚移走的工程」，而
/// canonicalize 失败不该让整个清单空掉（`resolve_safe_path` 会给出明确错误）。
pub(crate) fn allowed_roots_from(cfg: &crate::config::AppConfig) -> Vec<String> {
    let Some(primary) = cfg.workspace_root.clone() else {
        return Vec::new();
    };
    let primary_path = PathBuf::from(&primary);
    if !primary_path.is_dir() {
        return vec![primary];
    }
    let overrides = crate::eclipse_cp::active_overrides(&cfg.linked_overrides);
    let members = cfg.project_members.clone();
    let workspace =
        crate::workspace_projects::workspace_dir_of(&primary_path, cfg.workspace_dir.as_deref());
    let mut roots = vec![primary];
    for p in crate::workspace_projects::merge(
        &primary_path,
        &overrides,
        members.as_deref(),
        None,
        workspace.as_deref(),
    ) {
        let Some(root) = p.root else { continue };
        if !PathBuf::from(&root).is_dir() {
            continue;
        }
        if !roots.iter().any(|r| r.eq_ignore_ascii_case(&root)) {
            roots.push(root);
        }
    }
    roots
}

pub(crate) async fn allowed_project_roots(state: &AppState) -> Vec<String> {
    let cfg = state.config.read().await.clone();
    let fallback = cfg.workspace_root.clone().unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || allowed_roots_from(&cfg))
        .await
        .unwrap_or_else(|_| vec![fallback])
}
