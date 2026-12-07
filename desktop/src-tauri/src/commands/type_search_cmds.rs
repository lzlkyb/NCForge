//! 类型搜索（快速面板「类」模式）：工作区源码走本地索引，依赖 jar 复用全库类名目录。
//!
//! 以前只有 `workspace/symbol` 一条路，第一次搜类要等 jdt.ls 建完索引。现在工作区命中
//! 是纯磁盘扫描（毫秒级），jar 段从 `TypeCatalog` 取；两条都不依赖语言服务的就绪状态。
//! jdt.ls 仍由前端在「后端没给出任何结果」时兜底。

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;

use serde::Serialize;

use super::compile_cmds::{lookup_index, warm_index, workspace_roots};
use crate::java_types::TypeCatalog;
use crate::nc_home;
use crate::nc_index::ClassIndex;
use crate::state::AppState;
use crate::workspace_types::TypeHit;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TypeSearchOut {
    pub workspace: Vec<TypeHit>,
    pub jars: Vec<TypeHit>,
    /// 依赖 jar 目录还没建好（首次建类索引很慢，或语言服务刚拉起）。本次先只给工作区结果。
    pub jars_pending: bool,
    /// 工作区索引还在后台建（首次查询）：本次结果为空，界面应退回文件名匹配。
    pub indexing: bool,
    pub elapsed_ms: u64,
}

/// 「已经有人在后台建 jar 目录」的在飞标记：连续敲键时不要排一队重复构建。
static CATALOG_WARMING: AtomicBool = AtomicBool::new(false);

/// 打开工作区后预热类型索引。
///
/// 第一次搜类要遍历七千多个 `.java`（未命中缓存时还要逐个解析），几百毫秒到几秒。
/// 放在打开工作区后后台做掉，用户第一次找类就是毫秒级——「查询要快」的前提是
/// 别把建索引的那一下留给正在等结果的输入框。
pub fn spawn_prewarm_types(state: Arc<AppState>) {
    tauri::async_runtime::spawn(async move {
        let root = {
            let cfg = state.config.read().await;
            cfg.workspace_root.clone()
        };
        let Some(root) = root else { return };
        // 目录必须与查询时一致：写 `config_dir` 根、读 `config_dir/type-index` 的话，
        // 预热等于白跑，下一次查询仍从头建索引。
        let cache_dir = state.config_dir.join("type-index");
        let _ = tauri::async_runtime::spawn_blocking(move || {
            // A queued warmup must not build an obsolete workspace after a switch.
            if state.config.blocking_read().workspace_root.as_deref() != Some(root.as_str()) {
                return;
            }
            // Admission belongs to the worker that actually scans, including cached
            // indexes that return immediately and queue background verification.
            let _ = crate::workspace_types::shared_opt(&PathBuf::from(root), &cache_dir);
        })
        .await;
    });
}

#[tauri::command]
pub async fn search_types(
    state: tauri::State<'_, Arc<AppState>>,
    query: String,
    limit: Option<usize>,
) -> Result<TypeSearchOut, String> {
    let started = Instant::now();
    let q = query.trim().to_string();
    let limit = limit.unwrap_or(30).clamp(1, 100);
    if q.is_empty() {
        return Ok(TypeSearchOut {
            workspace: Vec::new(),
            jars: Vec::new(),
            jars_pending: false,
            indexing: false,
            elapsed_ms: 0,
        });
    }
    let (_, root) = workspace_roots(&state).await?;
    let cache_dir = state.config_dir.join("type-index");
    let query_for_index = q.clone();
    let index = tauri::async_runtime::spawn_blocking(move || {
        // 不阻塞：一份索引都没有时先回「正在建」，别让输入框等几十秒
        crate::workspace_types::shared_opt(&root, &cache_dir)
    })
    .await
    .map_err(|e| format!("工作区类型索引任务失败：{e}"))?;
    let indexing = index.is_none();
    let workspace = index.map_or_else(Vec::new, |i| i.search(&query_for_index, limit));

    let (mut jars, jars_pending) = match jar_catalog(&state).await {
        Ok(Some((index, catalog))) => (search_jars(&index, &catalog, &q, limit, &workspace), false),
        Ok(None) => (Vec::new(), true),
        // An unavailable NC home cannot become ready through polling. Workspace
        // results remain usable instead of claiming a JAR build is in progress.
        Err(_) => (Vec::new(), false),
    };
    // 工作区源码优先：jar 里同名的类不再重复列一遍
    jars.retain(|j| !workspace.iter().any(|w| w.name == j.name));

    Ok(TypeSearchOut {
        workspace,
        jars,
        jars_pending,
        indexing,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

/// 工作区符号搜索的结果。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SymbolSearchOut {
    pub items: Vec<crate::workspace_types::SymbolHit>,
    /// 索引里一共多少条成员（用于说明「搜的是多大范围」）。
    pub total: usize,
    /// 工作区索引还在后台建（首次查询）：本次结果为空，界面应退回语言服务或提示。
    pub indexing: bool,
    pub elapsed_ms: u64,
}

/// 方法 / 字段级搜索（快速面板「工作区符号」）。
///
/// 与 `search_types` 共用同一份索引：它本来就要读每个 `.java` 才能拿到类声明，
/// 顺手把成员解析出来不额外扫盘。这样「搜方法名」不再依赖 jdt.ls——语言服务只
/// 剩「依赖 jar 里的成员」这一段需要用，而那是本地索引覆盖不到的少数场景。
#[tauri::command]
pub async fn search_workspace_symbols(
    state: tauri::State<'_, Arc<AppState>>,
    query: String,
    limit: Option<usize>,
) -> Result<SymbolSearchOut, String> {
    let started = Instant::now();
    let q = query.trim().to_string();
    let limit = limit.unwrap_or(50).clamp(1, 200);
    if q.is_empty() {
        return Ok(SymbolSearchOut {
            items: Vec::new(),
            total: 0,
            indexing: false,
            elapsed_ms: 0,
        });
    }
    let (_, root) = workspace_roots(&state).await?;
    let cache_dir = state.config_dir.join("type-index");
    let query_for_index = q.clone();
    let found = tauri::async_runtime::spawn_blocking(move || {
        crate::workspace_types::shared_opt(&root, &cache_dir).map(|index| {
            (
                index.search_symbols(&query_for_index, limit),
                index.symbol_len(),
            )
        })
    })
    .await
    .map_err(|e| format!("工作区符号索引任务失败：{e}"))?;
    let indexing = found.is_none();
    let (items, total) = found.unwrap_or_default();

    Ok(SymbolSearchOut {
        items,
        total,
        indexing,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

/// `Ok(None)` means a build is pending; `Err` means JAR search is unavailable.
async fn jar_catalog(
    state: &Arc<AppState>,
) -> Result<Option<(Arc<ClassIndex>, Arc<TypeCatalog>)>, String> {
    {
        let run = state.lang.lock().unwrap_or_else(|e| e.into_inner());
        // 焦点实例的目录（catalog 是共享 NC home 索引，与具体实例无关；
        // 没有焦点实例时退回下面按 NC home 现建/现取的路）
        if let Some((index, catalog, _)) = run
            .focus()
            .and_then(|i| i.session.as_ref())
            .and_then(|s| s.completion_catalog.as_ref())
        {
            return Ok(Some((index.clone(), catalog.clone())));
        }
    }
    let home_cfg = state.config.read().await.nc_home.clone();
    let home = nc_home::resolve(home_cfg.as_deref())?;
    let home = PathBuf::from(home.root);
    let Some((index, _)) = lookup_index(&home, "")? else {
        // Queries must also work when startup prewarming was disabled. Returning
        // pending alone leaves every later query waiting for an unstarted build.
        let cache = super::build_engine::index_cache_path(&state.config_dir, &home);
        warm_index(home, cache);
        return Ok(None);
    };
    if let Some(catalog) = TypeCatalog::shared_existing(&index) {
        return Ok(Some((index, catalog)));
    }
    warm_catalog(state, index.clone());
    Ok(None)
}

/// 后台把 `type-names.json` 载入进程内目录；下一次查询就能直接用上。
fn warm_catalog(state: &Arc<AppState>, index: Arc<ClassIndex>) {
    if CATALOG_WARMING.swap(true, Ordering::SeqCst) {
        return;
    }
    let cache = state.config_dir.join("lang").join("type-names.json");
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(parent) = cache.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = TypeCatalog::shared_cancellable(&index, &cache, &|_, _| {}, &|| false);
        CATALOG_WARMING.store(false, Ordering::SeqCst);
    });
}

fn search_jars(
    index: &Arc<ClassIndex>,
    catalog: &Arc<TypeCatalog>,
    query: &str,
    limit: usize,
    workspace: &[TypeHit],
) -> Vec<TypeHit> {
    catalog
        .search_fuzzy(index, query, limit.saturating_mul(2).min(100))
        .into_iter()
        .filter(|c| !workspace.iter().any(|w| w.name == c.name))
        .map(|c| {
            let (package, simple) = match c.name.rsplit_once('.') {
                Some((p, s)) => (p.to_string(), s.to_string()),
                None => (String::new(), c.name.clone()),
            };
            let jar = index
                .jars
                .get(c.jar as usize)
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_default();
            TypeHit {
                name: c.name,
                simple,
                package,
                // TypeCatalog 给的是 CompletionItemKind（7/8/13），前端按 LSP SymbolKind 取字母
                kind: match c.kind {
                    8 => 11,
                    13 => 10,
                    _ => 5,
                },
                file: String::new(),
                module: String::new(),
                jar,
                line: 1,
                column: 1,
            }
        })
        .take(limit)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn unavailable_nc_home_is_not_pending() {
        let root = crate::test_support::tmp("type-search-unavailable");
        let config = crate::config::AppConfig {
            nc_home: Some(root.join("missing-home").to_string_lossy().into_owned()),
            ..Default::default()
        };
        let state = AppState::new(config, root.clone());
        assert!(jar_catalog(&state).await.is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
}
