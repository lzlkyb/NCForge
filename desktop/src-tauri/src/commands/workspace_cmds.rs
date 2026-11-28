//! 工作区文件命令：选定工程根目录、列目录、读/写文本文件、新建/重命名/删除。
//!
//! 所有路径都先过 `security::path::resolve_safe_path`（白名单 = 工作区工程清单，
//! 见 `allowed_project_roots`），前端传 `..` 或结构上越界的路径会被拒绝。
//! 真正的 IO 都在 `workspace.rs`（纯逻辑，可单测），这里只做「解析路径 + 转发 +
//! 放进阻塞线程」。

use std::path::{Path, PathBuf};
use std::sync::Arc;

use tauri::{Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

use crate::encoding_reg::{self, EncodingMark, EncodingRegistry};
use crate::security::path::display_path;
use crate::state::AppState;
use crate::workspace::{self, DirItem, Eol, FileContent, NewEntryKind, TextEncoding};

use super::workspace_allowlist::allowed_project_roots;

/// 换工作区时把文件监听跟着换掉（旧监听 Drop 即停）。
///
/// 监听起不来不影响切目录：树还有展开与手动刷新，监听只决定「外部改动后要不要自动刷新」。
///
/// v2 多工程：`extra_roots` 是链接工程的根（调用方按 `roots_of` 算好，去掉主根）。
/// 它们也要监听——SVN 脏标记记在各自的账上，否则链接工程的改动永远不进增量。
pub fn restart_watcher(
    app: &tauri::AppHandle,
    state: &AppState,
    root: &str,
    extra_roots: Vec<PathBuf>,
) {
    let handle = app.clone();
    let emit: Arc<dyn Fn(crate::watcher::WatchBatch) + Send + Sync> = Arc::new(move |batch| {
        // 顺带把外部改动的 `.java` 推给 jdt.ls：影子源根是 junction，它自己看不见
        // 穿透后的改动（见 `lang_cmds::notify_external_changes` 的注释）。
        // 放在 emit 之前：文件树刷新与「语言服务知道代码变了」是两条独立链路，
        // 前者失败不该拖住后者。
        if !batch.java.is_empty() {
            super::lang_cmds::notify_external_changes(&handle, &batch.java);
        }
        if let Err(e) = handle.emit(
            "fs-changed",
            serde_json::json!({
                "dirs": batch.dirs,
                "rescan": batch.rescan,
                // 外部源码改动单独一栏：树刷新与「要不要重编」是两条消费链
                "javaChanged": batch.java,
                "javaOverflow": batch.java_overflow,
                // 外部改动的所有可审查文本文件（含 .java）：刷新标签 / 时间线 / 色条 / 已审角标
                "reviewChanged": batch.review,
                "reviewOverflow": batch.review_overflow,
                // 文件名索引（转到文件）要不要作废：只在会进清单的文件增删改名时为真
                "filesChanged": batch.files_changed,
            }),
        ) {
            log::warn!("推送 fs-changed 失败：{e}");
        }
    });
    *state.watcher.lock().unwrap_or_else(|e| e.into_inner()) =
        match crate::watcher::WorkspaceWatcher::start(PathBuf::from(root), extra_roots, emit) {
            Ok(w) => Some(w),
            Err(e) => {
                log::warn!("文件监听未启动：{e}");
                None
            }
        };
}

/// 除主根以外的已导入工程根（给文件监听的额外监听目标用）。
///
/// 比较口径与 `svn_cmds::target_root` 的 `norm_root` 一致（大小写 / 分隔符不敏感）：
/// `roots_of` 返回 canonicalize 过的路径，与调用方的 `shown` 可能差盘符大小写。
/// 取不到清单（配置目录不存在等）时返回空——主根本身的监听不受影响。
pub fn linked_roots_except(cfg: &crate::config::AppConfig, primary: &str) -> Vec<PathBuf> {
    let norm = |s: &str| s.replace('\\', "/").trim_end_matches('/').to_lowercase();
    let want = norm(primary);
    match super::svn_cmds::roots_of(cfg) {
        Ok(roots) => roots
            .into_iter()
            .filter(|r| norm(&display_path(r)) != want)
            .collect(),
        Err(_) => Vec::new(),
    }
}

/// 当前工作区根；未选择时返回 Err，让前端引导用户先选目录。
async fn workspace_root(state: &AppState) -> Result<String, String> {
    state
        .config
        .read()
        .await
        .workspace_root
        .clone()
        .ok_or_else(|| "尚未选择工作区目录".to_string())
}

/// 把前端传来的路径解析成**工作区工程清单**内的真实路径（空路径 = 工作区根本身）。
///
/// async：内部走 `spawn_blocking`。canonicalize 是同步磁盘操作，在命令体里逐个
/// 文件跑会把 IPC 层堵住（审查报告 D2）。
///
/// 白名单与树顶显示集合同一份（`allowed_project_roots`）：多工程树把工作区里的
/// 工程并排显示，同级工程从「只读浏览」变成可新建 / 改名 / 删除（设计稿 v4 卡 5），
/// 读写关卡必须同步放宽，否则树上能点、后端必拒。当前工程内走快路（同
/// `resolve_tree_read_path`），跨工程才取全量清单。
async fn resolve_in_workspace(state: &AppState, requested: &str) -> Result<PathBuf, String> {
    let root = workspace_root(state).await?;
    let target = if requested.is_empty() {
        root.as_str()
    } else {
        requested
    };
    // 当前工程内的写操作是绝大多数：先按单根快路解析，失败（不存在 / 越界）再落到全量清单
    if std::path::Path::new(target).starts_with(&root) {
        if let Ok(path) = crate::security::path::resolve_safe_path_async(
            target.to_string(),
            vec![root.clone()],
            Vec::new(),
            true,
        )
        .await
        {
            return Ok(path);
        }
    }
    let roots = allowed_project_roots(state).await;
    crate::security::path::resolve_safe_path_async(target.to_string(), roots, Vec::new(), true)
        .await
}

async fn resolve_tree_read_path(state: &AppState, path: String) -> Result<PathBuf, String> {
    let primary = workspace_root(state).await?;
    let target = if path.is_empty() {
        primary.clone()
    } else {
        path
    };
    // Most tree reads stay inside the current project. Keep canonical path checks in this
    // fast path so a linked directory that leaves the root still uses the full allowlist.
    if std::path::Path::new(&target).starts_with(&primary) {
        if let Ok(path) = crate::security::path::resolve_safe_path_async(
            target.clone(),
            vec![primary],
            Vec::new(),
            true,
        )
        .await
        {
            return Ok(path);
        }
    }
    let roots = allowed_project_roots(state).await;
    crate::security::path::resolve_safe_path_async(target, roots, Vec::new(), true).await
}

/// 选择工程目录（系统文件夹对话框）。用户取消返回 null。
///
/// 对话框由后端拉起，前端不直接拿 `dialog:` 权限：插件权限一旦授予 WebView，
/// 任意脚本都能弹文件对话框；这里前端只拿到一个用户明确点选的路径字符串。
#[tauri::command]
pub async fn pick_folder(
    app: tauri::AppHandle,
    title: Option<String>,
    default_path: Option<String>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        // 挂到主窗口上：对话框与工作台同一个 owner，切换窗口时不会跑到后面去
        let owner = app.get_webview_window("main");
        let mut dialog = app.dialog().file();
        if let Some(w) = &owner {
            dialog = dialog.set_parent(w);
        }
        let dialog = match title.filter(|t| !t.trim().is_empty()) {
            Some(t) => dialog.set_title(t),
            None => dialog,
        };
        let dialog = match default_path.filter(|p| PathBuf::from(p.as_str()).is_dir()) {
            Some(p) => dialog.set_directory(p),
            None => dialog,
        };
        dialog
            .blocking_pick_folder()
            // `simplified` 去掉 Windows 的 `\\?\` 前缀，和 set_workspace 的展示形态一致
            .map(|p| p.simplified().to_string())
    })
    .await
    .map_err(|e| format!("文件夹选择器异常：{e}"))
}

/// 选择单个文件（系统文件对话框）。用户取消返回 null。
///
/// 与 `pick_folder` 同一套约束：对话框由后端拉起，WebView 不拿 `dialog:` 权限。
/// `extensions` 只影响筛选列表，不改变「用户能选什么」——调用方仍需自己校验扩展名。
#[tauri::command]
pub async fn pick_file(
    app: tauri::AppHandle,
    title: Option<String>,
    default_path: Option<String>,
    extensions: Option<Vec<String>>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let owner = app.get_webview_window("main");
        let mut dialog = app.dialog().file();
        if let Some(w) = &owner {
            dialog = dialog.set_parent(w);
        }
        if let Some(t) = title.filter(|t| !t.trim().is_empty()) {
            dialog = dialog.set_title(t);
        }
        let exts: Vec<String> = extensions
            .unwrap_or_default()
            .into_iter()
            .map(|e| e.trim().trim_start_matches('.').to_string())
            .filter(|e| !e.is_empty())
            .collect();
        if !exts.is_empty() {
            let refs: Vec<&str> = exts.iter().map(String::as_str).collect();
            dialog = dialog.add_filter("支持的文件", &refs);
        }
        let dialog = match default_path.filter(|p| PathBuf::from(p.as_str()).is_dir()) {
            Some(p) => dialog.set_directory(p),
            None => dialog,
        };
        dialog
            .blocking_pick_file()
            .map(|p| p.simplified().to_string())
    })
    .await
    .map_err(|e| format!("文件选择器异常：{e}"))
}

/// 读当前工作区根（未选择为 null）。
#[tauri::command]
pub async fn get_workspace(
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<Option<String>, String> {
    Ok(state.config.read().await.workspace_root.clone())
}

/// 设置工作区根并落盘。返回规范化后的路径（去掉 `\\?\` 前缀），前端用它刷新显示。
#[tauri::command]
pub async fn set_workspace(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
) -> Result<String, String> {
    let canonical = std::fs::canonicalize(path.trim()).map_err(|e| format!("目录不可用: {e}"))?;
    if !canonical.is_dir() {
        return Err("选择的不是目录".to_string());
    }
    // 🔴 目录选择器可能选到**工作区目录**（`C:\work\aier`）而不是里面的工程：
    // 直接拿它当会话根会把子工程当成 NC 模块（`module_of` = 根下第一级目录），
    // 编译 / 诊断的模块名全错，且索引找不到 `.project` 与 `.classpath`。
    // 先收敛成真正的工程根，后面的监听 / 预热 / 落盘一律用收敛后的值。
    let previous = state.config.read().await.workspace_root.clone();
    let resolved = crate::workspace_projects::pick_workspace_root(
        &canonical,
        previous.as_deref().map(std::path::Path::new),
    )?;
    let shown = display_path(&resolved);
    // update_config 而不是「读一份改一份写回去」：与服务页的 NC home / 堆上限
    // 共用同一把写锁，避免两处同时改配置时互相覆盖
    let target = shown.clone();
    state
        .update_config(move |cfg| {
            cfg.workspace_root = Some(target);
            Ok(())
        })
        .await?;
    // v2 多工程：换监听时把链接工程一起挂上（SVN 脏标记按根分账）
    let cfg = state.config.read().await.clone();
    let extras = linked_roots_except(&cfg, &shown);
    restart_watcher(&app, &state, &shown, extras);
    // 预处理：工作区打开后就开始建类索引，第一次保存不至于撞上 index-cold
    super::compile_cmds::spawn_prewarm(state.inner().clone());
    // 类型索引同步预热：换工程后第一次「找类」也要秒开
    super::type_search_cmds::spawn_prewarm_types(state.inner().clone());
    // jar 内符号索引：换 NC home 后旧索引作废，趁换工程一并重建
    super::jar_symbol_cmds::spawn_prewarm_jar_symbols(state.inner().clone());
    super::library_cmds::spawn_prewarm_library(state.inner().clone());
    // 新工作区的改动清单：缓存是「本进程 + 同一个根」，换根必然作废，重新预热一遍
    super::svn_cmds::spawn_prewarm_svn(app.clone(), state.inner().clone());
    // 常驻 resolver 显式退场（设计 §4：切工作区 → 旧 resolver 退出，新工作区首次查询
    // 重新 init）。不依赖 resolve 里的 env_key 懒换代——那条路要等下一次查询才杀，
    // 用户不点就赖到空闲 TTL。杀子进程放 spawn_blocking，不占 tokio worker。
    let _ = tauri::async_runtime::spawn_blocking(crate::bind_resolver::shutdown).await;
    Ok(shown)
}

/// 列目录（`path` 为空 = 工作区根）。
///
/// 白名单放宽到「当前工作区 + 关联工程根」：文件树要能浏览其它工程的目录，
/// 这只是读列表；写操作仍只允许当前工作区。
#[tauri::command]
pub async fn fs_list_dir(
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
) -> Result<Vec<DirItem>, String> {
    let dir = resolve_tree_read_path(&state, path).await?;
    tauri::async_runtime::spawn_blocking(move || workspace::list_dir(&dir))
        .await
        .map_err(|e| format!("后台任务失败: {e}"))?
}

/// 索引一个源码根的包目录，沿用文件树的读取范围。
#[tauri::command]
pub async fn fs_package_dirs(
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
) -> Result<Vec<workspace::PackageDir>, String> {
    if path.is_empty() {
        return Err("未指定源码根".into());
    }
    let dir = resolve_tree_read_path(&state, path).await?;
    tauri::async_runtime::spawn_blocking(move || workspace::package_dirs(&dir))
        .await
        .map_err(|e| format!("后台任务失败: {e}"))?
}

/// 只识别当前已展开目录里的 Java 文件，读取权限与列目录一致。
#[tauri::command]
pub async fn fs_java_kinds(
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
    names: Vec<String>,
) -> Result<std::collections::BTreeMap<String, crate::java_tree::JavaKind>, String> {
    if names.len() > crate::java_tree::MAX_BATCH || path.is_empty() {
        return Err("Java 类型识别批次超出范围".into());
    }
    let dir = resolve_tree_read_path(&state, path).await?;
    tauri::async_runtime::spawn_blocking(move || crate::java_tree::kinds_in_directory(&dir, names))
        .await
        .map_err(|e| format!("后台任务失败: {e}"))
}

/// Java 大纲可以查看关联工程，权限与文件树一致。
#[tauri::command]
pub async fn fs_java_outline_source(
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
) -> Result<String, String> {
    let roots = allowed_project_roots(&state).await;
    let file =
        crate::security::path::resolve_safe_path_async(path, roots, Vec::new(), true).await?;
    tauri::async_runtime::spawn_blocking(move || {
        if !encoding_reg::is_java_source(&file) || !file.is_file() {
            return Err("只支持 Java 源文件".into());
        }
        let size = file
            .metadata()
            .map_err(|e| format!("读取 Java 文件失败：{e}"))?
            .len();
        if size > 512 * 1024 {
            return Err("文件过大，请在编辑器中查看结构".into());
        }
        workspace::read_text_file(&file).map(|doc| doc.text)
    })
    .await
    .map_err(|e| format!("后台任务失败: {e}"))?
}

/// 读文本文件（识别编码/换行，校验能否无损往返）。
#[tauri::command]
pub async fn fs_read_file(
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
) -> Result<FileContent, String> {
    let file = resolve_in_workspace(&state, &path).await?;
    tauri::async_runtime::spawn_blocking(move || workspace::read_text_file(&file))
        .await
        .map_err(|e| format!("后台任务失败: {e}"))?
}

/// 写文本文件，返回新的修改时间。磁盘已被其他程序改过时返回以 `CONFLICT` 开头的错误。
#[tauri::command]
pub async fn fs_write_file(
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
    text: String,
    encoding: TextEncoding,
    has_bom: bool,
    eol: Eol,
    expected_mtime_ms: Option<u64>,
) -> Result<u64, String> {
    if path.is_empty() {
        return Err("缺少文件路径".to_string());
    }
    let file = resolve_in_workspace(&state, &path).await?;
    tauri::async_runtime::spawn_blocking(move || {
        workspace::write_text_file(&file, &text, encoding, has_bom, eol, expected_mtime_ms)
    })
    .await
    .map_err(|e| format!("后台任务失败: {e}"))?
}

/// 在 `parent` 下新建空文件或文件夹，返回新条目的完整路径（前端拿它去打开/展开）。
#[tauri::command]
pub async fn fs_create(
    state: tauri::State<'_, Arc<AppState>>,
    parent: String,
    name: String,
    kind: NewEntryKind,
    // 新建 .java 时写入包名 + 类骨架（缺省不写，保持旧行为）
    template: Option<bool>,
) -> Result<String, String> {
    let dir = resolve_in_workspace(&state, &parent).await?;
    let templated = template.unwrap_or(false);
    let created = tauri::async_runtime::spawn_blocking(move || {
        if templated {
            workspace::create_entry_templated(&dir, &name, kind)
        } else {
            workspace::create_entry(&dir, &name, kind)
        }
    })
    .await
    .map_err(|e| format!("后台任务失败: {e}"))??;
    Ok(display_path(&created))
}

/// 「新建 Java 类型」对话框的预览：包名、将写入的内容、换行符、不能创建的原因。
#[tauri::command]
pub async fn fs_java_preview(
    state: tauri::State<'_, Arc<AppState>>,
    parent: String,
    name: String,
    kind: crate::file_template::JavaKind,
    header: Option<String>,
) -> Result<crate::file_template::JavaPreview, String> {
    let dir = resolve_in_workspace(&state, &parent).await?;
    tauri::async_runtime::spawn_blocking(move || {
        crate::file_template::preview_with_header(&dir, &name, kind, header.as_deref())
    })
    .await
    .map_err(|e| format!("后台任务失败: {e}"))
}

/// 按种类新建 Java 类型文件（名字不带 `.java`），返回新文件完整路径。
#[tauri::command]
pub async fn fs_create_java(
    state: tauri::State<'_, Arc<AppState>>,
    parent: String,
    name: String,
    kind: crate::file_template::JavaKind,
    header: Option<String>,
) -> Result<String, String> {
    let dir = resolve_in_workspace(&state, &parent).await?;
    let created = tauri::async_runtime::spawn_blocking(move || {
        workspace::create_java_type_with_header(&dir, &name, kind, header.as_deref())
    })
    .await
    .map_err(|e| format!("后台任务失败: {e}"))??;
    Ok(display_path(&created))
}

/// 同目录内改名，返回新路径。新名字可以是仅大小写不同的（Windows 上要中转到临时名）。
#[tauri::command]
pub async fn fs_rename(
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
    new_name: String,
) -> Result<String, String> {
    if path.is_empty() {
        return Err("不能重命名工作区根目录".to_string());
    }
    let old = resolve_in_workspace(&state, &path).await?;
    let renamed =
        tauri::async_runtime::spawn_blocking(move || workspace::rename_entry(&old, &new_name))
            .await
            .map_err(|e| format!("后台任务失败: {e}"))??;
    Ok(display_path(&renamed))
}

/// 删除文件或文件夹。文件夹必须带 `recursive`，前端会先数清文件数再问一次。
#[tauri::command]
pub async fn fs_delete(
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
    recursive: bool,
) -> Result<(), String> {
    if path.is_empty() {
        return Err("不能删除工作区根目录".to_string());
    }
    let target = resolve_in_workspace(&state, &path).await?;
    tauri::async_runtime::spawn_blocking(move || workspace::delete_entry(&target, recursive))
        .await
        .map_err(|e| format!("后台任务失败: {e}"))?
}

/// 编码标记：挑出「磁盘上是 UTF-8、Eclipse 却会按 GBK 读」的 `.java` 文件。
///
/// 只影响展示（树上标 `UTF-8!`），不改任何文件；解析不了的路径直接跳过——
/// 树传上来的路径本来就是工作区内的，跳过只可能是文件刚被删掉。
///
/// v2（2026-11-24）：白名单与读写同一份（`allowed_project_roots`）——树并排显示
/// 全部导入工程，别工程目录同样要出标记。登记表也按**归属工程根**分别载：
/// `rel_key` 是相对所属根算的（Eclipse 写的是工程内相对路径），拿主工程的表去查
/// 别工程的文件会全部漏标。
#[tauri::command]
pub async fn fs_encoding_marks(
    state: tauri::State<'_, Arc<AppState>>,
    paths: Vec<String>,
) -> Result<Vec<EncodingMark>, String> {
    encoding_marks(state.inner(), paths).await
}

async fn encoding_marks(state: &AppState, paths: Vec<String>) -> Result<Vec<EncodingMark>, String> {
    let roots = allowed_project_roots(state).await;
    if roots.is_empty() {
        return Err("尚未选择工作区目录".to_string());
    }
    let mut targets: Vec<(String, PathBuf)> = Vec::new();
    for shown in paths {
        if !encoding_reg::is_java_source(std::path::Path::new(&shown)) {
            continue;
        }
        // 逐个 canonicalize 是同步磁盘操作：走 spawn_blocking，不能在命令体里排队跑
        // （一棵树可能一次传上百个 .java，审查报告 D2）
        let file = crate::security::path::resolve_safe_path_async(
            shown.clone(),
            roots.clone(),
            Vec::new(),
            true,
        )
        .await;
        if let Ok(file) = file {
            targets.push((shown, file));
        }
    }
    if targets.is_empty() {
        return Ok(Vec::new());
    }
    tauri::async_runtime::spawn_blocking(move || {
        // 根也要 canonicalize：文件和根必须同一种形态（Windows 上都带 `\\?\`），
        // `starts_with` 与 `rel_key` 的 `strip_prefix` 才不会对不上
        let roots: Vec<PathBuf> = roots
            .iter()
            .map(|r| std::fs::canonicalize(r).unwrap_or_else(|_| PathBuf::from(r)))
            .collect();
        // 按归属工程根分组：登记表在各工程自己的 `.settings` 里，键是工程内相对路径，
        // 必须各载各的表。解析不到归属根（白名单内不该发生）就当文件刚被删掉，跳过。
        let mut groups: Vec<(PathBuf, Vec<(String, PathBuf)>)> = Vec::new();
        for (shown, file) in targets {
            let Some(owning) = owning_root(&file, &roots) else {
                continue;
            };
            match groups.iter_mut().find(|(r, _)| *r == owning) {
                Some((_, v)) => v.push((shown, file)),
                None => groups.push((owning, vec![(shown, file)])),
            }
        }
        let mut out: Vec<EncodingMark> = Vec::new();
        for (root, files) in groups {
            let reg = EncodingRegistry::load(&root);
            for (shown, file) in files {
                if let Some(issue) = encoding_reg::check_java(&file, &root, &reg) {
                    out.push(EncodingMark {
                        path: shown,
                        registered: issue.registered,
                    });
                }
            }
        }
        out
    })
    .await
    .map_err(|e| format!("后台任务失败: {e}"))
}

/// 文件归属的工程根：命中的根里取**最长**的那个。
///
/// 嵌套工程（成员目录就在工作区里）时内层工程才是 owner——它的 `.settings` 才是
/// 该文件的登记表。两条根同为文件前缀时必然呈祖先关系，最长即最深。
fn owning_root(file: &Path, roots: &[PathBuf]) -> Option<PathBuf> {
    roots
        .iter()
        .filter(|r| file.starts_with(r))
        .max_by_key(|r| r.as_os_str().len())
        .cloned()
}

/// 数目录下的文件数（递归），删除确认弹窗用。传文件路径返回 1。
#[tauri::command]
pub async fn fs_count_files(
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
) -> Result<u64, String> {
    let target = resolve_in_workspace(&state, &path).await?;
    tauri::async_runtime::spawn_blocking(move || {
        if target.is_dir() {
            workspace::count_files(&target)
        } else {
            1
        }
    })
    .await
    .map_err(|e| format!("后台任务失败: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::tmp;

    /// 写一个「磁盘 UTF-8、含中文」的 `.java`——正是标记要抓的形态。
    fn java_with_chinese(dir: &Path, rel: &str) -> PathBuf {
        let f = dir.join(rel);
        std::fs::create_dir_all(f.parent().unwrap()).unwrap();
        std::fs::write(&f, "// 中文注释\npublic class X {}\n").unwrap();
        f
    }

    fn write_prefs(dir: &Path, text: &str) {
        let d = dir.join(".settings");
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("org.eclipse.core.resources.prefs"), text).unwrap();
    }

    fn marked(marks: &[EncodingMark]) -> Vec<&str> {
        let mut v: Vec<&str> = marks.iter().map(|m| m.path.as_str()).collect();
        v.sort_unstable();
        v
    }

    #[tokio::test]
    async fn 别工程的_java_也出标记_登记表按各自工程判() {
        let base = tmp("enc-marks-multi");
        let primary = base.join("primary");
        let member = base.join("member");
        std::fs::create_dir_all(primary.join("src")).unwrap();
        std::fs::create_dir_all(member.join("src")).unwrap();
        let cfg = crate::config::AppConfig {
            workspace_root: Some(primary.to_string_lossy().to_string()),
            project_members: Some(vec![crate::config::ProjectMemberConfig {
                name: "member".into(),
                path: member.to_string_lossy().to_string(),
            }]),
            ..Default::default()
        };
        let st = AppState::new(cfg, base.clone());

        // 主工程什么都没登记 ⇒ 要标记
        let p = java_with_chinese(&primary, "src/Primary.java");
        // 成员工程：Member.java 登记为 UTF-8（Eclipse 会按 UTF-8 读）⇒ 不标记；
        // Other.java 没登记 ⇒ 要标记。两张表必须分开用。
        let m_reg = java_with_chinese(&member, "src/Member.java");
        let m_plain = java_with_chinese(&member, "src/Other.java");
        write_prefs(&member, "encoding//src/Member.java=UTF-8\n");
        // 白名单外：UTF-8 中文也不是我们要标的（树根本不会展开到那）
        let outside = tmp("enc-marks-outside");
        let out_file = java_with_chinese(&outside, "Outside.java");
        // 非 .java 与已删除文件：直接跳过，不进结果也不报错
        let txt = primary.join("src/notes.txt");
        std::fs::write(&txt, "键=值\n").unwrap();
        let gone = primary.join("src/Gone.java");

        let shown = |f: &Path| f.to_string_lossy().to_string();
        let marks = encoding_marks(
            &st,
            vec![
                shown(&p),
                shown(&m_reg),
                shown(&m_plain),
                shown(&out_file),
                shown(&txt),
                shown(&gone),
            ],
        )
        .await
        .expect("命令不该失败");

        let mut want = vec![shown(&p), shown(&m_plain)];
        want.sort_unstable();
        assert_eq!(
            marked(&marks),
            want,
            "别工程文件也要出标记；成员登记为 UTF-8 的不标记；白名单外/非 java/已删除一律跳过"
        );
        assert!(
            marks.iter().all(|m| m.registered.is_none()),
            "这三个文件都没登记编码，registered 应为 None"
        );
    }

    #[tokio::test]
    async fn 嵌套成员用内层工程的登记表_最长匹配() {
        // 成员目录就在主工程**里面**：文件同时挂在两条根下，归属必须是内层成员，
        // 否则它的 `.settings` 永远用不上、UTF-8 登记会被主工程的空表盖掉。
        let base = tmp("enc-marks-nested");
        let primary = base.join("primary");
        let nested = primary.join("nested");
        std::fs::create_dir_all(primary.join("src")).unwrap();
        std::fs::create_dir_all(nested.join("src")).unwrap();
        let cfg = crate::config::AppConfig {
            workspace_root: Some(primary.to_string_lossy().to_string()),
            project_members: Some(vec![crate::config::ProjectMemberConfig {
                name: "nested".into(),
                path: nested.to_string_lossy().to_string(),
            }]),
            ..Default::default()
        };
        let st = AppState::new(cfg, base.clone());

        let p = java_with_chinese(&primary, "src/Primary.java");
        let reg = java_with_chinese(&nested, "src/Reg.java");
        let plain = java_with_chinese(&nested, "src/Plain.java");
        write_prefs(&nested, "encoding//src/Reg.java=UTF-8\n");

        let shown = |f: &Path| f.to_string_lossy().to_string();
        let marks = encoding_marks(&st, vec![shown(&p), shown(&reg), shown(&plain)])
            .await
            .expect("命令不该失败");

        let mut want = vec![shown(&p), shown(&plain)];
        want.sort_unstable();
        assert_eq!(
            marked(&marks),
            want,
            "嵌套成员的登记表必须盖过主工程：Reg.java 登记了 UTF-8 就不标记"
        );
    }

    #[tokio::test]
    async fn 没选工作区时报错_不静默返回空() {
        let st = AppState::new(crate::config::AppConfig::default(), tmp("enc-marks-noroot"));
        let err = encoding_marks(&st, vec!["whatever/A.java".into()])
            .await
            .expect_err("未选工作区必须报错");
        assert!(err.contains("尚未选择工作区目录"), "unexpected: {err}");
    }

    #[test]
    fn 归属根取最长匹配() {
        let roots = [
            PathBuf::from("/ws/primary"),
            PathBuf::from("/ws/primary/nested"),
        ];
        assert_eq!(
            owning_root(Path::new("/ws/primary/nested/src/A.java"), &roots),
            Some(PathBuf::from("/ws/primary/nested")),
            "两条根都是前缀时取最深的"
        );
        assert_eq!(
            owning_root(Path::new("/ws/primary/src/A.java"), &roots),
            Some(PathBuf::from("/ws/primary"))
        );
        assert_eq!(owning_root(Path::new("/elsewhere/A.java"), &roots), None);
        assert_eq!(
            owning_root(Path::new("/ws/primary-other/A.java"), &roots),
            None
        );
    }
}
