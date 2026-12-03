//! 编译命令：按文件所在模块调用 ecj，产物写到 `<模块>/classes`（与 Eclipse 一致）。
//!
//! 真正的算法在 `compile.rs` / `nc_index.rs`（纯逻辑，可单测），这里只管：
//! 找 NC home 与 ecj、懒建类索引（带磁盘缓存）、把进度推给前端、把阻塞工作放进后台线程。

use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::app_error::{AppError, ErrorClass};
use crate::compile::{self, CompileResult};
use crate::security::path::display_path;
use crate::state::AppState;

// 类索引缓存与编译闸在 compile_index（体量门禁拆分）；对外路径保持不变。
pub(crate) use super::compile_index::invalidate_index;
pub use super::compile_index::spawn_prewarm;
pub(super) use super::compile_index::{
    cache_seed, cached_index, index_ready, lookup_index, seed_key, warm_index, CompileSlot,
};
// 多工程归属（v2，「打开谁编译谁」）的路径解析在 compile_roots（体量门禁拆分）；
// 对外路径保持不变：`super::compile_cmds::ProjectRoots` 等仍解析到这里。
pub(super) use super::compile_roots::{resolve_in_root_at, resolve_in_roots, ProjectRoots};

/// ecj 候选顺序：外部资源包（按需下载安装）→ 安装包资源目录（v0.1.0 及以前的
/// 旧安装兜底）→ 源码树资源（开发模式）。
pub(super) fn find_ecj(config_dir: &Path) -> Result<PathBuf, String> {
    let mut cands = Vec::new();
    if let Some(dir) = crate::resource_pack::active_dir(config_dir, crate::resource_pack::PACK_ECJ)
    {
        cands.push(dir.join("ecj-3.17.jar"));
    }
    cands.push(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("ecj")
            .join("ecj-3.17.jar"),
    );
    cands.into_iter().find(|p| p.is_file()).ok_or_else(|| {
        "找不到 Java 编译器组件（ecj）。请点击下载按钮，或到设置 → 维护 → 组件与更新下载，然后重新编译"
            .to_string()
    })
}

/// 常驻 ecj 桥 jar（可选）：安装包资源目录 → 源码树（开发模式）。
/// 找不到不算错误——编译会退回一次一进程，只是每次多花 0.6~0.9 秒。
pub(super) fn find_ecj_bridge(app: &tauri::AppHandle) -> Option<PathBuf> {
    use tauri::Manager;
    let mut dirs = Vec::new();
    if let Ok(dir) = app.path().resource_dir() {
        dirs.push(dir.join("ecj-bridge"));
    }
    dirs.push(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("ecj-bridge"),
    );
    crate::ecj_worker::find_jar(&dirs)
}

/// 工作区根的两个写法：`raw` 是配置里的原值（`resolve_safe_path` 的白名单要它），
/// `canon` 是 canonicalize + 去掉 `\\?\` 前缀的版本（`strip_prefix` 用它）。
///
/// 单独抽出来是因为批量编译要解析几十个文件——每次都 canonicalize 一遍根目录等于白算
/// （网络盘上尤其明显），而一次保存里根不会变。
pub(super) async fn workspace_roots(state: &AppState) -> Result<(String, PathBuf), String> {
    let raw = state
        .config
        .read()
        .await
        .workspace_root
        .clone()
        .ok_or_else(|| "尚未选择工作区目录".to_string())?;
    // canonicalize 是同步磁盘操作，不能跑在 async 体里（审查报告 D2）
    let for_canon = raw.clone();
    let canon = tauri::async_runtime::spawn_blocking(move || {
        std::fs::canonicalize(&for_canon).map_err(|e| format!("工作区目录不可用: {e}"))
    })
    .await
    .map_err(|e| format!("后台任务失败: {e}"))??;
    Ok((raw, PathBuf::from(display_path(&canon))))
}

/// 编译成功后投送工程元数据（META-INF → NCHOME）。失败只写一行编译日志，
/// 不影响本次编译结果——投送是「让下次启动读到新 upm」，不是编译的前置条件。
pub(super) fn deploy_after_compile(
    enabled: bool,
    config_dir: &Path,
    root: &Path,
    nc_home: &Path,
    overrides: &[crate::eclipse_cp::LinkedOverride],
    log: &dyn Fn(&str),
) {
    if !enabled {
        return;
    }
    match crate::nchome_deploy::deploy_for_workspace(config_dir, root, nc_home, overrides, true) {
        Ok(r) => {
            for line in crate::nchome_deploy::summary_lines(&r) {
                log(&line);
            }
        }
        Err(e) => log(&format!("元数据投送失败（不影响编译结果）：{e}")),
    }
}

/// 编译 `path` 所在的模块（make 语义）。`path` 可以是模块目录，也可以是模块内任一文件；
/// 进度以 `compile-log` 事件逐行推给前端，返回值是完整结果（含问题列表与模块账本）。
///
/// 先按依赖闭包把被依赖的模块带到最新（Auto：没变就跳），再编目标模块；
/// 依赖编不过 → 目标标 blocked，不起 JVM。强制全量是另一个命令
/// （`build_rebuild_module`「重新编译本模块」），两个入口语义不再混用。
///
/// `root`（v2）：显式目标工程根。给了就必须在导入清单里，且 `path` 落在它下面；
/// 不给则按 `path` 归属（多根最长匹配）——「打开谁编译谁」的默认形态。
#[tauri::command]
pub async fn compile_module(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
    root: Option<String>,
) -> Result<CompileResult, String> {
    let roots = ProjectRoots::load(&state).await?;
    let resolved = match root.as_deref() {
        Some(r) => resolve_in_root_at(&roots, roots.index_of(r)?, &path).await?,
        None => resolve_in_roots(&roots, &path).await?.ok_or_else(|| {
            "所选路径不在任何已导入工程的模块里（工程根应是 newar 这类包含各模块的目录）"
                .to_string()
        })?,
    };
    let module = resolved.module;
    let ctx = super::build_engine::context_for_root(app, state.inner(), resolved.root).await?;
    tauri::async_runtime::spawn_blocking(move || {
        // 同进程只允许一轮编译（前端标志挡不住切页/双击/命令重入）
        let _slot = CompileSlot::acquire()
            .ok_or_else(|| "已有一次编译在进行，等它完成再试（或点「取消」）".to_string())?;
        // 清取消标志必须在**拿到槽之后**：在命令入口清的话，第二个请求（双击/重入）
        // 会把用户刚点给正在跑的那一轮的「取消」悄悄吞掉。
        ctx.st
            .compile_cancel
            .store(false, std::sync::atomic::Ordering::SeqCst);
        let closure = super::build_engine::make_closure(&ctx, &module);
        if closure.len() > 1 {
            ctx.log(&format!("make：{}", closure.join(" → ")));
        }
        let mut results: Vec<CompileResult> = Vec::new();
        let mut extra_ledgers: Vec<compile::ModuleBuildResult> = Vec::new();
        let mut files = 0usize;
        let mut dep_failed = false;
        for m in &closure {
            let is_target = m.eq_ignore_ascii_case(&module);
            if dep_failed {
                let reason = "依赖的模块编不过，已阻断（先修依赖再编）";
                ctx.log(&format!("[{m}] {reason}"));
                extra_ledgers.push(compile::ModuleBuildResult {
                    module: m.clone(),
                    status: "blocked".to_string(),
                    error_count: 0,
                    warning_count: 0,
                    duration_ms: 0,
                    source_count: 0,
                    out_dir: String::new(),
                    cleaned: 0,
                    reason: Some(reason.to_string()),
                });
                continue;
            }
            // 依赖不投送元数据（它们的 upm 没变）；目标按用户配置投送
            match super::build_engine::build_one(
                &ctx,
                m,
                super::build_engine::Mode::Auto,
                is_target,
                0,
            ) {
                Ok(b) => {
                    if b.result.error_count > 0 {
                        dep_failed = true;
                    }
                    files += b.result.source_count;
                    results.push(b.result);
                }
                Err(e) if e.starts_with("CANCELLED:") => return Err(e),
                Err(e) => {
                    dep_failed = true;
                    ctx.log(&format!("[{m}] 失败：{e}"));
                    extra_ledgers.push(compile::ModuleBuildResult {
                        module: m.clone(),
                        status: "failed".to_string(),
                        error_count: 0,
                        warning_count: 0,
                        duration_ms: 0,
                        source_count: 0,
                        out_dir: String::new(),
                        cleaned: 0,
                        reason: Some(e),
                    });
                }
            }
        }
        let mut merged = super::build_engine::merge_compile_results(results, files);
        merged.modules.extend(extra_ledgers);
        merged.ok = merged.error_count == 0
            && !merged
                .modules
                .iter()
                .any(|l| l.status == "failed" || l.status == "blocked");
        // make 的每个模块结果也进历史：「为什么这次慢」要能按模块回答
        super::build_engine::append_history(&ctx, &merged);
        Ok(merged)
    })
    .await
    .map_err(|e| format!("后台任务失败: {e}"))?
}

/// `compile_file` 的结果。
///
/// 为什么不是 `Option<CompileResult>`：跳过有四种完全不同的原因，调用方要分别处理——
/// 「索引还没建好」该提示一次、「有编译在跑」该等一下重排、「不是 .java / 不在模块里」
/// 该彻底静默。用一个 `null` 表达全部，前端只能靠猜，于是把「跳过」说成
/// 「已有一次编译在进行」这种误导文案。
#[derive(Debug, serde::Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum CompileFileOutcome {
    Done { result: CompileResult },
    Skipped { code: &'static str, message: String },
}

/// `compile_file` 的分桶：归属工程根下标 →（模块名 → 待编文件）。
type FileBuckets = Vec<(usize, Vec<(String, Vec<PathBuf>)>)>;

/// 编译**一批文件**（编辑器保存后自动编译走这条；手动「编译当前文件」传一个）。
///
/// 一批里可能跨模块，按模块分组后**每组一轮 JVM**：ecj 启动约 0.9 s，一个文件一轮
/// 的话「连续保存 5 个文件」就是 5 秒纯等待。同模块的多个文件丢进同一份参数文件，
/// 与在 Eclipse 里连续保存的效果一致。
///
/// 代价见 `docs/NCForge-自动编译-调研与方案-20261104.md` §4.1：**发现不了跨文件的
/// 签名变更**——改了方法参数只重编当前文件，引用方仍是旧字节码，运行期才炸。
/// 所以它只是第一道网，签名传播由随后的 `compile_incremental` 补（含跨模块引用方）。
///
/// **不看 `auto_compile` 开关**：那个开关是「保存后要不要自动编」的前端偏好，
/// 由 `autoCompileQueue` 在入队前判；命令本身必须无条件可用，否则手动
/// 「编译当前文件」在关掉自动编译后就永远失败了。
#[tauri::command]
pub async fn compile_file(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    paths: Vec<String>,
) -> Result<CompileFileOutcome, String> {
    // 先把能编的挑出来：非 `.java`、不在任何模块里的路径都是「没什么可编的」，
    // 不是错误——保存 xml/properties，或工程根下散放的 .java 都会走到这里。
    // v2：按**归属工程根**分桶——一批可能跨工程（两个工程的文件都开着、都保存了），
    // 每根一个 `Ctx`（classpath / 清单 / 脏集都按那个根算），同模块名不会串。
    let roots = ProjectRoots::load(&state).await?;
    let mut buckets: FileBuckets = Vec::new();
    let mut skip_message: Option<String> = None;
    for p in paths {
        if !p.to_ascii_lowercase().ends_with(".java") {
            skip_message.get_or_insert_with(|| format!("{p} 不是 .java 文件，没有可编译的内容"));
            continue;
        }
        let Some(r) = resolve_in_roots(&roots, &p).await? else {
            skip_message.get_or_insert_with(|| {
                "这些文件不在任何已导入工程的模块里（工程根应是 newar 这类包含各模块的目录）"
                    .to_string()
            });
            continue;
        };
        let groups = match buckets.iter_mut().find(|(i, _)| *i == r.root_idx) {
            Some((_, groups)) => groups,
            None => {
                buckets.push((r.root_idx, Vec::new()));
                &mut buckets.last_mut().expect("刚 push 进去").1
            }
        };
        match groups.iter_mut().find(|(m, _)| *m == r.module) {
            Some((_, files)) => {
                if !files.contains(&r.target) {
                    files.push(r.target);
                }
            }
            None => groups.push((r.module, vec![r.target])),
        }
    }
    if buckets.is_empty() {
        return Ok(CompileFileOutcome::Skipped {
            code: "no-module",
            message: skip_message.unwrap_or_else(|| "没有可编译的 .java 文件".to_string()),
        });
    }
    let mut per_root: Vec<super::build_engine::Ctx> = Vec::with_capacity(buckets.len());
    for (idx, _) in &buckets {
        per_root.push(
            super::build_engine::context_for_root(
                app.clone(),
                state.inner(),
                roots.canon(*idx).to_path_buf(),
            )
            .await?,
        );
    }
    let groups_of = buckets.into_iter().map(|(_, g)| g).collect::<Vec<_>>();

    tauri::async_runtime::spawn_blocking(move || {
        // 索引还没建好就先跳过：首次冷扫 10~100 秒，把它挂在「保存」上会一直亮着
        // 「编译中」（期间命令面板里的编译项全灰），而自动编译这条链路又刻意不写
        // 编译日志，用户只会看到编辑器卡住。顺手在后台起一次建索引，下次保存就能编上。
        // 索引按 NC home 分（全局），几个根共用一份，看第一个就行。
        if !index_ready(&per_root[0].nc_home) {
            warm_index(per_root[0].nc_home.clone(), per_root[0].cache_path.clone());
            return Ok(CompileFileOutcome::Skipped {
                code: "index-cold",
                message:
                    "NC 类索引还在建立（首次约 10~100 秒），这次保存先不编译；建好后下一次保存会自动编上"
                        .to_string(),
            });
        }
        // 拿不到闸说明另一次编译正在跑：跳过并让前端重排（不是失败，也不是「编过了」）
        let Some(_slot) = CompileSlot::acquire() else {
            return Ok(CompileFileOutcome::Skipped {
                code: "busy",
                message: "已有一次编译在进行，等它完成再试".to_string(),
            });
        };
        // 能拿到闸说明此刻没有别的编译，上一轮的取消标志已经过期，必须清掉，
        // 否则用户上次点过「取消」，从此每次保存都立刻 CANCELLED
        per_root[0]
            .st
            .compile_cancel
            .store(false, std::sync::atomic::Ordering::SeqCst);
        // 自动编译不写 compile-log（那是手动编译的输出面板）；fast=true 让 JVM 参数
        // 偏向「起得快」。也**不投送元数据**：单个 class 与 upm 无关。
        // 跨工程时每根各跑一轮：ecj 的 classpath 是那个工程自己的，混在一轮里
        // 会拿 A 工程的 jar 解 B 工程的类。
        let mut results = Vec::with_capacity(per_root.len());
        for (ctx, groups) in per_root.into_iter().zip(groups_of) {
            let (result, _) = super::build_engine::compile_files(&ctx, groups, true, true)?;
            results.push(result);
        }
        Ok(CompileFileOutcome::Done {
            result: super::build_engine::merge_compile_results(results, 0),
        })
    })
    .await
    .map_err(|e| format!("后台任务失败: {e}"))?
}

/// 对一批文件所在的模块跑一次**模块级增量**（空闲补齐 / 外部改动）。
///
/// 与 `compile_file` 的分工：`compile_file` 是保存后的快速反馈，只编改动文件；
/// 本命令按清单判断 class 结构是否变了（桥 struct 指纹，Eclipse
/// `hasStructuralChanges` 同口径）、哪些引用方要跟着编。两者串起来才是
/// 「保存先出 class，空闲再修复结构传播」。
///
/// 清单里保留了单文件编译前的结构指纹并标 pending（见 `build_engine::compile_files`），
/// 所以这里能看见「结构变了」；如果单文件编译把新指纹也写进去，这一步会永远 Skip。
/// 结构变化还会按源码引用传播到其它模块（`build_engine::propagate_structural`），
/// drain 到稳定。空闲路径尽力而为：不收敛 / 解析不出时记警告，保底全量是
/// 「编译全部模块」的职责，不在后台静默拉起整库。
#[tauri::command]
pub async fn compile_incremental(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    paths: Vec<String>,
) -> Result<CompileResult, String> {
    // v2：按**归属工程根**分桶。一批可能跨工程（两个工程的文件都开着、都保存了），
    // 每根一个 `Ctx` 串行跑——编译闸本来就只允许一轮，跨根也不会更慢。
    let roots = ProjectRoots::load(&state).await?;
    // (root_idx, 模块名, 文件)；保序 = 首现序
    let mut buckets: Vec<(usize, Vec<String>, Vec<PathBuf>)> = Vec::new();
    for p in paths {
        if !p.to_ascii_lowercase().ends_with(".java") {
            continue;
        }
        let Some(r) = resolve_in_roots(&roots, &p).await? else {
            continue;
        };
        match buckets.iter_mut().find(|(i, _, _)| *i == r.root_idx) {
            Some((_, modules, files)) => {
                if !modules.iter().any(|m| m.eq_ignore_ascii_case(&r.module)) {
                    modules.push(r.module);
                }
                files.push(r.target);
            }
            None => buckets.push((r.root_idx, vec![r.module], vec![r.target])),
        }
    }
    if buckets.iter().all(|(_, m, _)| m.is_empty()) {
        return Err("这些文件不在任何已导入工程的模块里，没有可增量编译的内容".to_string());
    }
    let mut per_root: Vec<super::build_engine::Ctx> = Vec::with_capacity(buckets.len());
    for (idx, _, _) in &buckets {
        per_root.push(
            super::build_engine::context_for_root(
                app.clone(),
                state.inner(),
                roots.canon(*idx).to_path_buf(),
            )
            .await?,
        );
    }
    let jobs = buckets
        .into_iter()
        .map(|(_, modules, files)| (modules, files))
        .collect::<Vec<_>>();
    tauri::async_runtime::spawn_blocking(move || {
        let _slot = CompileSlot::acquire()
            .ok_or_else(|| "已有一次编译在进行，跳过这次空闲增量".to_string())?;
        per_root[0]
            .st
            .compile_cancel
            .store(false, std::sync::atomic::Ordering::SeqCst);
        let mut results = Vec::with_capacity(per_root.len());
        let mut files = 0usize;
        for (ctx, (modules, java_paths)) in per_root.into_iter().zip(jobs) {
            let r = super::build_engine::incremental_modules(&ctx, &modules, &java_paths)?;
            files += r.source_count;
            results.push(r);
        }
        Ok(super::build_engine::merge_compile_results(results, files))
    })
    .await
    .map_err(|e| format!("后台任务失败: {e}"))?
}

/// 取消当前编译。
///
/// 只置一个标志：ecj 子进程在 40ms 一次的等待循环里被看到就杀掉，轮与轮之间也会检查，
/// 所以最坏 40ms 生效。不做「杀进程表」之类的花活——同一时刻本来就只有一轮编译。
#[tauri::command]
pub fn compile_cancel(state: tauri::State<'_, Arc<AppState>>) {
    state
        .compile_cancel
        .store(true, std::sync::atomic::Ordering::SeqCst);
}

/// 按依赖顺序编译一个工程里的全部模块。
///
/// 与 `compile_module` 的差别只有两点：编哪些、按什么顺序。代价在于**失败即停**——
/// 被依赖的模块编不过时，后面的模块只会报一堆「找不到符号」的连带错误，
/// 那种刷屏比停下来更难定位。
///
/// `root`（v2）：显式目标工程根——「编译这个工程的全部模块」。不给则编会话根
/// （旧行为）。给了但不在导入清单里 → 拒。
#[tauri::command]
pub async fn compile_all_modules(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    force_full: Option<bool>,
    skip_deploy: Option<bool>,
    root: Option<String>,
) -> Result<CompileResult, String> {
    let mut ctx = match root.as_deref() {
        Some(r) => {
            let roots = ProjectRoots::load(&state).await?;
            let idx = roots.index_of(r)?;
            super::build_engine::context_for_root(
                app,
                state.inner(),
                roots.canon(idx).to_path_buf(),
            )
            .await?
        }
        None => super::build_engine::context(app, state.inner()).await?,
    };
    // 组合开发流程显式投送一次；这里只覆盖本次上下文，不改变用户的自动投送配置。
    if skip_deploy.unwrap_or(false) {
        ctx.deploy_on_start = false;
    }
    tauri::async_runtime::spawn_blocking(move || {
        super::build_engine::build_all(&ctx, force_full.unwrap_or(false))
    })
    .await
    .map_err(|e| format!("后台任务失败: {e}"))?
}

/// 按依赖顺序编译**关联工程**（P1）：`EyePortal → pm → newar` 这种闭包一次编完。
///
/// 与 [`compile_all_modules`] 的差别只有「编哪些」：那个只编**一个工程内部**的 NC 模块
/// （`newar/aim`、`newar/bc`…），不会去编 `pm`、`EyePortal`。这正是「启动 EyePortal
/// 就把 pm、newar 一起按顺序编译」的落点。
///
/// 顺序由 [`super::launch_project::build_order`] 给（依赖在前），**不按目录名字母序**。
/// 投送由调用方决定：`deploy=false` 时各工程都不投（启动那一步统一投一次，避免
/// 3 个工程各投一遍还互相顶掉同名 upm）。
pub(super) async fn compile_projects_impl(
    app: tauri::AppHandle,
    state: &Arc<AppState>,
    primary: &Path,
    force_full: bool,
    deploy: bool,
) -> Result<CompileResult, String> {
    let cfg = state.config.read().await.clone();
    let overrides = crate::eclipse_cp::active_overrides(&cfg.linked_overrides);
    let (order, notes) = super::launch_project::build_order(primary, &overrides);
    if order.is_empty() {
        return Err(format!(
            "{} 的依赖闭包里没有可编译的工程",
            primary.display()
        ));
    }
    let mut ctxs = Vec::with_capacity(order.len());
    for dir in order {
        let mut ctx =
            super::build_engine::context_for_root(app.clone(), state, dir.to_path_buf()).await?;
        // 投送**只做一轮**，而且只在主工程那一轮：它排在闭包末尾，投的就是整条闭包的
        // 产物。三个工程各投一遍不是「多投两次」而已——`nchome_deploy` 按「本次工程集」
        // 算接口占用并回撤自己写过的文件，先投 newar 会把 pm/EyePortal 上次投的组件
        // 当成「不归本次管」撤掉，再投回来。中途那一版 NCHOME 是残缺的。
        // 判据是「这个 ctx 是不是主工程」，不是位置：有环时主工程不落在末尾。
        if !deploy || !super::launch_project::same_root(&ctx.root, primary) {
            ctx.deploy_on_start = false;
        }
        ctxs.push(ctx);
    }
    if let Some(first) = ctxs.first() {
        // 说明先落到日志：被覆盖表停用的、`.classpath` 指向不存在目录的，都要看得见
        for n in &notes {
            first.log(n);
        }
        let names: Vec<String> = ctxs
            .iter()
            .map(|c| super::build_engine::project_label(&c.root))
            .collect();
        first.log(&format!(
            "编译闭包（依赖在前）：{}（{} 个工程）",
            names.join(" → "),
            names.len()
        ));
    }
    tauri::async_runtime::spawn_blocking(move || {
        super::build_engine::build_projects(&ctxs, force_full)
    })
    .await
    .map_err(|e| format!("后台任务失败: {e}"))?
}

/// 把闭包编译的字符串错误分成「用户取消」「我们的 bug」「用户代码不过」三类。
///
/// 取消仍保留 `CANCELLED:` 前缀：前端 `isCompileCancelled` 既认 code 也认这个前缀，
/// 老路径（`compile_all_modules` 等返 String 的命令）不受影响。
fn compile_projects_error(e: String) -> AppError {
    // 判前缀而不是 `== compile::CANCELLED`：取消文案有几种（「已取消：X 未编译」），
    // 常量只是其中最长的那条。前端也是按 `CANCELLED:` 前缀认的。
    if e.starts_with("CANCELLED:") {
        return AppError::new("compile.cancelled", ErrorClass::Cancelled, e);
    }
    if e.starts_with("后台任务失败") {
        return AppError::internal("compile.joinFailed", e);
    }
    AppError::data("compile.failed", e)
}

/// 按依赖顺序编译主工程及其关联工程（`root` 必填：这条命令的存在意义就是指定工程）。
///
/// 失败不中断其它工程（用户要看到全貌）；取消则后续工程不再开始。
#[tauri::command]
pub async fn compile_projects(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    root: String,
    force_full: Option<bool>,
    skip_deploy: Option<bool>,
) -> Result<CompileResult, AppError> {
    let roots = ProjectRoots::load(&state)
        .await
        .map_err(|e| AppError::env("compile.roots", e))?;
    let idx = roots
        .index_of(&root)
        .map_err(|e| AppError::input("compile.badRoot", e))?;
    let primary = roots.canon(idx).to_path_buf();
    compile_projects_impl(
        app,
        state.inner(),
        &primary,
        force_full.unwrap_or(false),
        !skip_deploy.unwrap_or(false),
    )
    .await
    .map_err(compile_projects_error)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn result(errors: usize, jars: usize, jars_in: Vec<u32>) -> CompileResult {
        CompileResult {
            ok: errors == 0,
            duration_ms: 100,
            source_count: 1,
            error_count: errors,
            warning_count: 0,
            problems: (0..errors)
                .map(|i| compile::Problem {
                    severity: "error".to_string(),
                    file: format!("C:/w/m/A{i}.java"),
                    line: 1,
                    message: "x".to_string(),
                })
                .collect(),
            jar_count: jars,
            rounds: 1,
            out_dir: "C:/w/m/classes".to_string(),
            diagnostics: Vec::new(),
            resolved_jars: jars_in,
            modules: Vec::new(),
        }
    }

    #[test]
    fn 多模块结果按字段合并而不是相加_jar_数() {
        let merged = super::super::build_engine::merge_compile_results(
            vec![result(0, 16, vec![1, 2]), result(2, 40, vec![3])],
            3,
        );
        assert_eq!(merged.source_count, 2);
        assert_eq!(merged.error_count, 2);
        assert_eq!(merged.problems.len(), 2);
        // jar 数是「这一轮挂了多少」，取峰值；相加会得到 56 这种没有意义的数
        assert_eq!(merged.jar_count, 40);
        assert_eq!(merged.rounds, 2);
        assert_eq!(merged.duration_ms, 200);
        // 单文件结果里的 resolved_jars 是整模块 seed 的子集，不该被当成新 seed 用
        assert!(merged.resolved_jars.is_empty());
        assert!(!merged.ok);
        // 跨模块时不能只报第一个模块的产物目录
        assert_eq!(merged.out_dir, "2 个模块 · 3 个文件");
    }

    #[test]
    fn 单模块时保留真实产物目录() {
        let merged =
            super::super::build_engine::merge_compile_results(vec![result(0, 16, vec![])], 1);
        assert_eq!(merged.out_dir, "C:/w/m/classes");
    }

    #[test]
    fn 全部无错才算_ok() {
        let merged = super::super::build_engine::merge_compile_results(
            vec![result(0, 1, vec![]), result(0, 1, vec![])],
            2,
        );
        assert!(merged.ok);
        assert_eq!(merged.error_count, 0);
    }
}
