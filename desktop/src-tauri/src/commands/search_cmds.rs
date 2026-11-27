//! 搜索命令：把 `search::search` 包成 IPC 命令。
//!
//! 路径解析、工作区白名单、阻塞线程的范式都沿用 `workspace_cmds`：
//! 这里只取当前工作区根（搜索天然覆盖整个工作区，不需要单文件路径参数），
//! 然后把纯逻辑丢进 spawn_blocking，避免一次全量扫盘卡住 async 运行时。

use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Arc, OnceLock};
use std::time::Instant;

use serde::Serialize;

use crate::config::AppConfig;
use crate::search::{self, ReplaceOutcome, SearchGate, SearchOptions, SearchOutcome};
use crate::state::AppState;

#[derive(serde::Deserialize)]
pub struct OverlayRef {
    path: String,
    key: String,
}
fn resolve_overlay(
    root: &Path,
    options: &mut SearchOptions,
    refs: Option<Vec<OverlayRef>>,
) -> Result<(), String> {
    use std::collections::BTreeMap;
    use std::sync::Mutex;
    static CACHE: OnceLock<Mutex<BTreeMap<(PathBuf, String), String>>> = OnceLock::new();
    let mut cache = CACHE
        .get_or_init(|| Mutex::new(BTreeMap::new()))
        .lock()
        .map_err(|_| "overlay cache lock")?;
    let refs = refs.unwrap_or_default();
    // Resolve into request-owned strings while locked: later edits cannot alter an in-flight search.
    for reference in refs {
        let key = (root.to_path_buf(), reference.key);
        if let Some(doc) = options
            .overlay
            .iter()
            .find(|doc| doc.path == reference.path)
        {
            cache.insert(key, doc.text.clone());
        } else {
            let text = cache.get(&key).ok_or("OVERLAY_CACHE_MISS")?.clone();
            options.overlay.push(search::OverlayDoc {
                path: reference.path,
                text,
            });
        }
    }
    let mut bytes: usize = cache.values().map(|text| text.len()).sum();
    while bytes > 16 * 1024 * 1024 {
        let Some(key) = cache.keys().next().cloned() else {
            break;
        };
        if let Some(text) = cache.remove(&key) {
            bytes -= text.len();
        }
    }
    Ok(())
}

/// 同时运行的全量扫描上限。单次扫描已经 8 线程，2 个足够让「搜索页 + 快速面板」
/// 互不阻塞，又不至于几个积压的旧搜索一起抢磁盘。
const SCAN_SLOTS: usize = 2;

fn gate() -> &'static SearchGate {
    static GATE: OnceLock<SearchGate> = OnceLock::new();
    GATE.get_or_init(|| SearchGate::new(SCAN_SLOTS))
}

/// 取消某个来源正在跑的搜索（快速面板关闭时调用）。没有在跑的就什么也不做。
#[tauri::command]
pub fn search_cancel(source: String) {
    gate().cancel(&source);
}

/// 「全部工程搜索」的总预算：工程一多，逐个 20 秒会变成几分钟。
/// 单个工程仍按 20 秒封顶，剩余预算不够就按剩下的跑，跑完再标记截断。
const MULTI_PROJECT_BUDGET_MS: u128 = 60_000;
const PER_PROJECT_BUDGET_MS: u128 = 20_000;

/// `source`：调用方标识（如 `palette`）。同来源的新搜索会取消旧的；不传则互不影响。
#[tauri::command]
pub async fn search_workspace(
    state: tauri::State<'_, Arc<AppState>>,
    mut options: SearchOptions,
    overlay_refs: Option<Vec<OverlayRef>>,
    source: Option<String>,
) -> Result<SearchOutcome, String> {
    let request = gate().register(source.as_deref());
    let root = state
        .config
        .read()
        .await
        .workspace_root
        .clone()
        .ok_or_else(|| "尚未选择工作区目录".to_string())?;
    let root = PathBuf::from(root);
    // 没有包就在这里排一次后台建包：本次搜索仍走磁盘，下一次开始走包。
    // 放在命令入口而不是 `search` 模块里——建包要 config_dir，纯逻辑模块不碰配置。
    // 主工作区要登记成 primary：文件监听只重建它，依赖工程的包各自排队。
    let cache = state.config_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        resolve_overlay(&root, &mut options, overlay_refs)?;
        crate::content_pack::ensure_primary(&root, &cache);
        request.run(|cancel| {
            search::search_cancellable(&root, &options, search::TIME_BUDGET_MS, cancel)
        })
    })
    .await
    .map_err(|e| format!("后台任务失败: {e}"))?
}

/// 流式搜索：每扫到一批就推一次事件，边扫边出结果。
///
/// 快速面板的 `#内容` 用它：以前是「点完等到扫完才一次性返回」，newar 上要 1~3 秒，
/// 面板上只有一行「查询中…」。现在第一批命中几十毫秒就到，用户能看到列表在长。
///
/// `stream` 是调用方生成的标识：前端拿它把事件分给对应的那次查询（连续敲键会有
/// 多个搜索在飞，旧的被 `source` 取消）。最终结果仍由命令返回值给出，事件只是预览。
#[tauri::command]
pub async fn search_workspace_stream(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    mut options: SearchOptions,
    overlay_refs: Option<Vec<OverlayRef>>,
    source: Option<String>,
    stream: String,
) -> Result<SearchOutcome, String> {
    use tauri::Emitter;
    let request = gate().register(source.as_deref());
    let root = state
        .config
        .read()
        .await
        .workspace_root
        .clone()
        .ok_or_else(|| "尚未选择工作区目录".to_string())?;
    let root = PathBuf::from(root);
    let cache = state.config_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        resolve_overlay(&root, &mut options, overlay_refs)?;
        crate::content_pack::ensure_primary(&root, &cache);
        request.run(|cancel| {
            search::search_stream(&root, &options, search::TIME_BUDGET_MS, cancel, &|batch| {
                let _ = app.emit(
                    "search:batch",
                    serde_json::json!({ "stream": stream, "hits": batch }),
                );
            })
        })
    })
    .await
    .map_err(|e| format!("后台任务失败: {e}"))?
}

/// 在工作区内替换全部命中。范围与搜索完全一致（同一套候选收集）。
///
/// **多工程（v2 去「当前工程」身份后）**：`dirs` 为空 = 「全部工程」范围，对每个
/// 显示工程各跑一次替换（与 `search_projects` 同一份 `workspace_search_roots` 口径，
/// 主工程插首位）——以前只有「范围工程」能替换，删档后「全部工程」必须还能替换，
/// 否则搜得到改不了是功能回退。`dirs` 非空 = 按组件范围：组件只属于**当前工程
/// 身份**（manifest 登记表按工程解释），只改主工程，不扩散到别的工程。
///
/// 为什么不让前端逐个文件改：编码与换行必须按原文件还原（NC 工程 GBK/UTF-8 混放、
/// 还有混合换行的老文件），这些逻辑后端已经有一份且被单测覆盖；前端再来一份必然分叉。
#[tauri::command]
pub async fn search_replace(
    state: tauri::State<'_, Arc<AppState>>,
    options: SearchOptions,
    replacement: String,
) -> Result<ReplaceOutcome, String> {
    let cfg = state.config.read().await.clone();
    let primary = cfg
        .workspace_root
        .clone()
        .ok_or_else(|| "尚未选择工作区目录".to_string())?;
    let primary_path = PathBuf::from(&primary);
    tauri::async_runtime::spawn_blocking(move || {
        // 组件范围：manifest 的组件属于当前工程身份，别的工程没有同一份登记表，
        // 套过去就是「每个工程都少改一堆文件」的静默错范围。
        if !options.dirs.is_empty() {
            return search::replace(&primary_path, &options, &replacement);
        }
        let (mut roots, _errors) = workspace_search_roots(&cfg);
        let name = primary_path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| primary.clone());
        roots.insert(0, (name, primary));
        search::replace_many(&roots, &options, &replacement)
    })
    .await
    .map_err(|e| format!("后台任务失败: {e}"))?
}

/// 工作区文件清单（「转到文件」用）。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileList {
    /// 相对工作区根、`/` 分隔。
    pub files: Vec<String>,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub projects: Vec<ProjectFiles>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub errors: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct ProjectFiles {
    pub name: String,
    pub root: String,
    pub files: Vec<String>,
}

/// 工作区文件清单（「转到文件」用）。
///
/// `linked` = 顺带列出**全部显示工程**的文件（与树顶同一份 `merge` 口径）：
/// 以前是 `.classpath` 闭包，同级工程在快速打开里根本找不到。主工程自己的文件
/// 由不带 `linked` 的那次调用提供，这里只列别的工程，避免同一条路径两个来源。
#[tauri::command]
pub async fn search_list_files(
    state: tauri::State<'_, Arc<AppState>>,
    linked: Option<bool>,
) -> Result<FileList, String> {
    // 整份克隆： guard 在这条语句结束就放掉，spawn_blocking 里不持锁
    let cfg = state.config.read().await.clone();
    let root = cfg
        .workspace_root
        .clone()
        .ok_or_else(|| "尚未选择工作区目录".to_string())?;
    let linked = linked.unwrap_or(false);
    let root = PathBuf::from(root);
    let cache_dir = state.config_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut result = FileList {
            files: vec![],
            truncated: false,
            projects: vec![],
            errors: vec![],
        };
        if linked {
            let (roots, errors) = workspace_search_roots(&cfg);
            result.errors = errors;
            for (name, root) in roots {
                let (files, cut) = search::list_files(Path::new(&root));
                result.truncated |= cut;
                result.projects.push(ProjectFiles { name, root, files });
            }
        } else {
            // A hot primary listing and the associated-project query run independently.
            (result.files, result.truncated) = search::list_files_cached(&root, &cache_dir);
        }
        result
    })
    .await
    .map_err(|e| format!("后台任务失败: {e}"))
}

/// 默认范围的搜索根：**工作区里的全部显示工程**。
///
/// 口径与文件树顶、元数据索引同一份（`workspace_projects::merge`，见
/// `bmf_cmds::roots()`）：以前这里是 `.classpath` 闭包，`newar` 的 `.classpath`
/// 一条 `/X` 引用都没有，闭包里只有它自己——芯片上写着「全部工程 8」、实际只搜
/// 1 个，数字与行为对不上号。停用的工程也搜：树照样显示它（徽标「已停用」），
/// 「全部显示工程」不该比树少一行。
///
/// 主工程不在返回值里：调用方自己插到首位（名字取目录名，与树顶行一致）。
fn workspace_search_roots(cfg: &AppConfig) -> (Vec<(String, String)>, Vec<String>) {
    let Some(primary) = cfg.workspace_root.clone() else {
        return (Vec::new(), Vec::new());
    };
    let primary_path = PathBuf::from(&primary);
    let mut roots: Vec<(String, String)> = Vec::new();
    let mut errors = Vec::new();
    for project in crate::workspace_projects::merge(
        &primary_path,
        &crate::eclipse_cp::active_overrides(&cfg.linked_overrides),
        cfg.project_members.as_deref(),
        cfg.project_working_set.as_deref(),
        crate::workspace_projects::workspace_dir_of(&primary_path, cfg.workspace_dir.as_deref())
            .as_deref(),
    ) {
        let Some(root) = project.root else {
            errors.push(format!("{}：工程目录不可用", project.name));
            continue;
        };
        if crate::workspace_projects::same_root(&root, &primary) {
            continue;
        }
        if !Path::new(&root).is_dir() {
            errors.push(format!("{}：工程目录不可用", project.name));
            continue;
        }
        // merge 已按工程根去重；这里再挡一次大小写变体，同一个根不搜两遍
        if !roots.iter().any(|(_, r)| r.eq_ignore_ascii_case(&root)) {
            roots.push((project.name, root));
        }
    }
    (roots, errors)
}

/// 丢掉文件清单缓存（文件树里新建 / 改名 / 删除后调用）。
///
/// 只清进程内那份：磁盘缓存会由下一次取清单的后台校准覆盖，不值得在这里同步写盘。
#[tauri::command]
pub fn search_invalidate_files() {
    search::invalidate_list_cache();
}

/// 搜索内容包的状态（状态栏 / 排查用）。
///
/// `ready == false && building == true` 表示首次建包还在跑，此时搜索走磁盘完整扫描。
#[tauri::command]
pub fn search_pack_status(
    state: tauri::State<'_, Arc<AppState>>,
) -> crate::content_pack::PackStatus {
    crate::content_pack::set_cache_dir(&state.config_dir);
    crate::content_pack::status()
}

/// 启动预热内容包：磁盘上有包就加载，没有就排一次后台建包。
///
/// 不阻塞窗口显示：`ensure` 只加载索引 + 排任务，真正的建包在 `content_pack` 的
/// 后台线程里做（首次两分钟左右，期间搜索走磁盘路径）。
pub fn spawn_prewarm_search_pack(state: Arc<AppState>) {
    tauri::async_runtime::spawn(async move {
        let root = {
            let cfg = state.config.read().await;
            cfg.workspace_root.clone()
        };
        let Some(root) = root else { return };
        let cache = state.config_dir.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            let _budget = crate::prewarm_budget::acquire();
            // A queued warmup must not build an obsolete workspace after a switch.
            if state.config.blocking_read().workspace_root.as_deref() != Some(root.as_str()) {
                return;
            }
            crate::content_pack::ensure_primary(&PathBuf::from(root), &cache);
        })
        .await;
    });
}

/// 一个工程的搜索结果。`path` 仍是相对该工程根的路径，打开时要配上 `root`。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSearch {
    pub project: String,
    pub root: String,
    pub outcome: SearchOutcome,
}

/// 全部关联工程的一次搜索：按工程分组返回，附上没搜成的工程原因。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectsSearchOutcome {
    pub projects: Vec<ProjectSearch>,
    /// 某个工程读盘失败（权限、盘符掉线）不会让整次搜索失败，列在这里。
    pub errors: Vec<String>,
    pub truncated: bool,
    pub elapsed_ms: u64,
    /// 被同来源的新搜索或显式取消打断；此时结果不完整。
    pub cancelled: bool,
}

/// 搜索工作区里的全部显示工程（默认范围）。
///
/// 逐个工程跑同一套 `search_with_budget`：并行读多个工程会把机械盘打满，
/// 而且结果顺序不稳定；串行的代价由总预算兜住。工程清单由后端按
/// `workspace_projects::merge` 解析（与文件树顶、元数据索引同一份口径），
/// 前端不能传任意路径进来。
///
/// 不接受 `dirs`（按组件范围）：manifest 的组件只属于**范围工程**，把它套到
/// 别的工程上会得到「每个工程都少搜一堆文件」的静默错范围。宁可明确拒绝。
#[tauri::command]
pub async fn search_projects(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    mut options: SearchOptions,
    overlay_refs: Option<Vec<OverlayRef>>,
    source: Option<String>,
    stream: Option<String>,
) -> Result<ProjectsSearchOutcome, String> {
    let request = gate().register(source.as_deref());
    if !options.dirs.is_empty() {
        return Err("按组件搜索只支持范围工程，请把范围切到「范围工程」或「组件」".to_string());
    }
    let cfg = state.config.read().await.clone();
    let primary = cfg
        .workspace_root
        .clone()
        .ok_or_else(|| "尚未选择工作区目录".to_string())?;
    let primary_path = PathBuf::from(&primary);
    let cache = state.config_dir.clone();

    tauri::async_runtime::spawn_blocking(move || {
        if !primary_path.is_dir() {
            return Err(format!("工作区目录不存在：{primary}"));
        }
        resolve_overlay(&primary_path, &mut options, overlay_refs)?;
        crate::content_pack::ensure_primary(&primary_path, &cache);
        Ok(request.run(|cancel| {
            let (mut roots, mut errors) = workspace_search_roots(&cfg);
            let name = primary_path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| primary.clone());
            roots.insert(0, (name, primary.clone()));

            let started = Instant::now();
            let mut projects = Vec::new();
            let mut truncated = false;
            for (project, root) in roots {
                if cancel.load(Ordering::Relaxed) {
                    truncated = true;
                    break;
                }
                let used = started.elapsed().as_millis();
                if used >= MULTI_PROJECT_BUDGET_MS {
                    truncated = true;
                    break;
                }
                let budget = PER_PROJECT_BUDGET_MS.min(MULTI_PROJECT_BUDGET_MS - used);
                // Overlay paths are relative to the primary root, never to an associated project.
                let project_options = options_for_project(&options, &root, &primary);
                let result = if let Some(stream) = stream.as_ref() {
                    use tauri::Emitter;
                    search::search_stream(
                        Path::new(&root),
                        &project_options,
                        budget,
                        cancel,
                        &|hits| {
                            let _ = app.emit(
                                "search:projects-batch",
                                serde_json::json!({
                                    "stream": stream, "project": project, "root": root, "hits": hits
                                }),
                            );
                        },
                    )
                } else {
                    search::search_cancellable(Path::new(&root), &project_options, budget, cancel)
                };
                match result {
                    Ok(outcome) => {
                        truncated |= outcome.truncated;
                        projects.push(ProjectSearch {
                            project,
                            root,
                            outcome,
                        });
                    }
                    Err(e) => errors.push(format!("{project}: {e}")),
                }
            }
            ProjectsSearchOutcome {
                projects,
                errors,
                truncated,
                elapsed_ms: started.elapsed().as_millis() as u64,
                cancelled: cancel.load(Ordering::Relaxed),
            }
        }))
    })
    .await
    .map_err(|e| format!("后台任务失败: {e}"))?
}

fn options_for_project(options: &SearchOptions, root: &str, primary: &str) -> SearchOptions {
    let mut selected = options.clone();
    if !root.eq_ignore_ascii_case(primary) {
        selected.overlay.clear();
        selected.priority.clear();
    }
    selected
}

#[cfg(test)]
mod workspace_search_roots_tests {
    use super::*;

    /// 在临时目录下建若干「工程」（含 `.project`，可选 `.classpath`），返回主工程路径。
    fn make_projects(tag: &str, names: &[(&str, bool)]) -> PathBuf {
        let ws = crate::test_support::tmp(tag);
        for (name, with_cp) in names {
            let p = ws.join(name);
            std::fs::create_dir_all(&p).unwrap();
            std::fs::write(p.join(".project"), "<projectDescription/>").unwrap();
            if *with_cp {
                std::fs::write(p.join(".classpath"), "<classpath/>").unwrap();
            }
        }
        ws.join(names[0].0)
    }

    fn cfg_with(primary: &Path) -> AppConfig {
        AppConfig {
            workspace_root: Some(primary.to_string_lossy().into_owned()),
            ..Default::default()
        }
    }

    /// v2：在 `cfg_with` 基础上**显式导入** members（顺序即导入顺序）。
    /// 没导入的同级工程不显示——「不自动扫目录」是 2026-11-24 拍板。
    fn cfg_with_members(primary: &Path, names: &[&str]) -> AppConfig {
        let ws = primary.parent().expect("主工程必有父目录");
        let mut cfg = cfg_with(primary);
        cfg.project_members = Some(
            names
                .iter()
                .map(|n| crate::config::ProjectMemberConfig {
                    name: (*n).to_string(),
                    path: ws.join(n).to_string_lossy().into_owned(),
                })
                .collect(),
        );
        cfg
    }

    /// 默认范围 = 工作区里的全部显示工程。`newar` 的 `.classpath` 一条 `/X`
    /// 引用都没有，闭包口径下「全部工程」实际只搜自己——导入的同级工程必须都在
    /// （本批的回归测试：芯片数字与真实搜索范围对齐）。v2：成员显式导入，
    /// 返回顺序 = merge 序（闭包在前、导入顺序补后），主工程由调用方另插首位。
    #[test]
    fn roots_cover_all_displayed_projects_not_just_closure() {
        let primary = make_projects(
            "search-ws-roots",
            &[
                ("newar", true),
                ("EyePortal", true),
                ("pm", true),
                ("db", false),
            ],
        );
        let cfg = cfg_with_members(&primary, &["db", "EyePortal", "pm"]);
        let (roots, errors) = workspace_search_roots(&cfg);
        let names: Vec<&str> = roots.iter().map(|(n, _)| n.as_str()).collect();
        // 主工程不进返回值（调用方自己插首位）；其余 = 导入顺序（merge 序）
        assert_eq!(names, vec!["db", "EyePortal", "pm"]);
        assert!(errors.is_empty());
        // 没有 .classpath 的工程照样搜得到：树也显示它（徽标「无 .classpath」）
        assert!(roots.iter().any(|(n, _)| n == "db"));
    }

    /// working set 配了就对搜索生效：只搜名单里的 + 主工程（主工程由调用方补）。
    /// v2：候选来自显式导入清单，没导入的工程本来就不搜。
    #[test]
    fn working_set_narrows_search_roots() {
        let primary = make_projects(
            "search-ws-set",
            &[("newar", true), ("EyePortal", true), ("pm", true)],
        );
        let mut cfg = cfg_with_members(&primary, &["EyePortal", "pm"]);
        cfg.project_working_set = Some(vec!["pm".to_string()]);
        let (roots, _errors) = workspace_search_roots(&cfg);
        let names: Vec<&str> = roots.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names, vec!["pm"]);
    }

    /// 没选工作区时返回空（调用方已经先报过「尚未选择工作区目录」）。
    #[test]
    fn no_workspace_root_returns_empty() {
        let (roots, errors) = workspace_search_roots(&AppConfig::default());
        assert!(roots.is_empty());
        assert!(errors.is_empty());
    }
}

#[cfg(test)]
mod overlay_cache_tests {
    use super::*;
    #[test]
    fn associated_same_relative_path_never_receives_primary_edits() {
        let mut options = SearchOptions::default();
        options.overlay.push(search::OverlayDoc {
            path: "A.java".into(),
            text: "unsaved primary text".into(),
        });
        options.priority.push("A.java".into());
        let primary = options_for_project(&options, "D:/primary", "D:/PRIMARY");
        let associated = options_for_project(&options, "D:/associated", "D:/primary");
        assert_eq!(primary.overlay[0].text, "unsaved primary text");
        assert!(associated.overlay.is_empty());
        assert!(associated.priority.is_empty());
        assert_eq!(options.overlay.len(), 1);
    }
    #[test]
    fn references_resolve_to_independent_request_snapshots() {
        let root = Path::new("overlay-cache-test");
        let mut initial = SearchOptions::default();
        initial.overlay.push(search::OverlayDoc {
            path: "A.java".into(),
            text: "old".into(),
        });
        let reference = || {
            Some(vec![OverlayRef {
                path: "A.java".into(),
                key: "v1".into(),
            }])
        };
        resolve_overlay(root, &mut initial, reference()).unwrap();
        let mut next = SearchOptions::default();
        resolve_overlay(root, &mut next, reference()).unwrap();
        assert_eq!(next.overlay[0].text, "old");
        initial.overlay[0].text = "new".into();
        assert_eq!(next.overlay[0].text, "old");
        let missing = Some(vec![OverlayRef {
            path: "A.java".into(),
            key: "missing".into(),
        }]);
        assert_eq!(
            resolve_overlay(root, &mut SearchOptions::default(), missing).unwrap_err(),
            "OVERLAY_CACHE_MISS"
        );
    }
}
