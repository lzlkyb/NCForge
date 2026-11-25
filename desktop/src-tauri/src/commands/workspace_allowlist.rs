//! 工作区工程的读 / 写白名单。
//!
//! 从 `workspace_cmds` 拆出来：那边已经顶到 Rust 600 行门禁，而这份清单是
//! **独立关注点**——文件树、manifest 读取、库文件阅读三处都要同一份口径。

use std::path::PathBuf;

use crate::state::AppState;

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
pub(crate) async fn allowed_project_roots(state: &AppState) -> Vec<String> {
    let cfg = state.config.read().await.clone();
    let Some(primary) = cfg.workspace_root.clone() else {
        return Vec::new();
    };
    let primary_path = PathBuf::from(&primary);
    if !primary_path.is_dir() {
        return vec![primary];
    }
    let overrides = crate::eclipse_cp::active_overrides(&cfg.linked_overrides);
    let members = cfg.project_members.clone();
    let fallback = primary.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut roots = vec![primary];
        for p in
            crate::workspace_projects::merge(&primary_path, &overrides, members.as_deref(), None)
        {
            let Some(root) = p.root else { continue };
            if !PathBuf::from(&root).is_dir() {
                continue;
            }
            if !roots.iter().any(|r| r.eq_ignore_ascii_case(&root)) {
                roots.push(root);
            }
        }
        roots
    })
    .await
    .unwrap_or_else(|_| vec![fallback])
}
