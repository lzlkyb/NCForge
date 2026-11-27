//! 元数据（BMF）命令层。
//!
//! 读：索引、详情、校验、生成预览、发布探针——全部只读，不碰数据库。
//! 写：仅编辑保存与向导新建两处，都先过工作区白名单，且必须由前端显式调用。
//! 这里不做「打开文件就顺手格式化」之类的隐式写入：BMF 里未知节点的字节要原样活着。

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::State;

use crate::bmf_export;
use crate::bmf_gen::{self, Generation};
use crate::bmf_gen_manifest::{self, DiffResult};
use crate::bmf_gen_plan;
use crate::bmf_gen_types::{GenPlan, GenProfile, Timings};
use crate::bmf_index::{self, BmfIndex, RootSpec};
use crate::bmf_model::BmfDoc;
use crate::bmf_nchome;
use crate::bmf_publish::{self, Probe};
use crate::bmf_refs;
use crate::bmf_rules::{self, Issue};
use crate::bmf_scaffold::{self, Scaffold, ScaffoldSpec};
use crate::bmf_write::{self, EditOp, WriteResult};
use crate::config::AppConfig;
use crate::eclipse_cp;
use crate::nc_home;
use crate::security::path::resolve_safe_path;
use crate::state::AppState;

/// 索引与读写范围：主工作区 + 同一份工作区工程清单（`workspace_projects::merge`）。
///
/// 与文件树顶行**同一份数据**：树上显示几个工程，元数据就索引几个、就能写几个。
/// 以前用的是 `.classpath` 依赖闭包——`newar` 的 `.classpath` 一条 `/X` 引用都没有，
/// 闭包里只有它自己一行，同级工程的 BMF 全都扫不到（设计稿 v4 §7）。
///
/// NC home 的 `modules` 仍不扫：那是安装目录，组件以万计，索引一次要几十秒；
/// POC 阶段看的是「自己工程里正在改的那几个 BMF」。
///
/// `cfg` 没有工作区时返回空——调用方各自决定是报错还是按空集继续。
pub(super) fn roots(cfg: &AppConfig) -> Vec<RootSpec> {
    let Ok(primary) = primary_root(cfg) else {
        return Vec::new();
    };
    let projects = crate::workspace_projects::merge(
        &primary,
        &eclipse_cp::active_overrides(&cfg.linked_overrides),
        cfg.project_members.as_deref(),
        cfg.project_working_set.as_deref(),
        crate::workspace_projects::workspace_dir_of(&primary, cfg.workspace_dir.as_deref())
            .as_deref(),
    );
    let mut out = vec![RootSpec {
        origin: "工作区".to_string(),
        path: primary.clone(),
    }];
    for p in projects {
        let Some(root) = p.root else { continue };
        let path = PathBuf::from(root);
        let norm = path.to_string_lossy();
        if crate::workspace_projects::same_root(&norm, &primary.to_string_lossy())
            || out.iter().any(|r| r.path == path)
        {
            continue;
        }
        out.push(RootSpec {
            origin: p.name,
            path,
        });
    }
    out
}

pub(super) fn primary_root(cfg: &AppConfig) -> Result<PathBuf, String> {
    let raw = cfg
        .workspace_root
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "还没有打开工作区：先在文件页选择一个工程".to_string())?;
    Ok(PathBuf::from(raw))
}

/// 写操作的白名单：工作区 + 全部显示工程。NC 安装目录不在其中。
pub(super) fn safe_write_path(cfg: &AppConfig, requested: &str) -> Result<PathBuf, String> {
    // 没开工作区时先给「去选工程」的提示，别让「白名单是空的」那条报错冒名
    primary_root(cfg)?;
    let allowed: Vec<String> = roots(cfg)
        .into_iter()
        .map(|r| r.path.to_string_lossy().into_owned())
        .collect();
    resolve_safe_path(requested, &allowed, &[], true)
}

/// 新建文件的目标必须符合索引口径：`<...>/METADATA/<code>.bmf`。
///
/// 后端兜底而不是只靠界面禁用：写在别处的文件索引扫不到，用户会以为创建失败；
/// 文件名与组件编码不一致时，索引里显示的名字和 component/@name 也会对不上。
fn check_scaffold_target(target: &Path, code: &str) -> Result<(), String> {
    let file = target
        .file_name()
        .map(|s| s.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let Some(stem) = file.strip_suffix(".bmf") else {
        return Err("目标文件必须以 .bmf 结尾".to_string());
    };
    if stem != code.to_lowercase() {
        return Err(format!("目标文件名应与组件编码一致：{code}.bmf"));
    }
    let parent = target
        .parent()
        .and_then(|p| p.file_name())
        .map(|s| s.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    if parent != "metadata" {
        return Err("目标必须放在 METADATA 目录下（否则索引扫不到）".to_string());
    }
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BmfDetail {
    pub path: String,
    pub encoding: String,
    pub eol: String,
    pub bom: bool,
    pub size: usize,
    pub sha256: String,
    pub mtime_ms: u64,
    pub component: crate::bmf_model::BmfComponent,
    pub entities: Vec<crate::bmf_model::Entity>,
    pub enums: Vec<crate::bmf_model::EnumDef>,
    pub relations: Vec<crate::bmf_model::Relation>,
    pub interfaces: Vec<crate::bmf_semantics::BusinessInterface>,
    pub references: Vec<crate::bmf_semantics::Reference>,
    pub dependencies: Vec<crate::bmf_semantics::Dependency>,
    pub issues: Vec<Issue>,
    pub unknown_tags: Vec<String>,
}

/// 扫索引。`force` = 忽略 size+mtime 缓存重扫一遍（文件被外部工具改过时用）。
#[tauri::command]
pub async fn bmf_index_scan(
    state: State<'_, Arc<AppState>>,
    force: Option<bool>,
) -> Result<BmfIndex, String> {
    let (cfg, cache_dir) = {
        let cfg = state.config.read().await.clone();
        (cfg, state.config_dir.clone())
    };
    // 没开工作区时先报「去选工程」，别静默返回一份空索引
    primary_root(&cfg)?;
    let list = roots(&cfg);
    let force = force.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        let key = memo_key(&list);
        if !force {
            if let Ok(g) = INDEX_MEMO.lock() {
                if let Some((k, at, idx)) = g.as_ref() {
                    if memo_fresh(k, &key, at.elapsed()) {
                        return idx.as_ref().clone();
                    }
                }
            }
        }
        let idx = bmf_index::scan(&list, Some(&cache_dir), force);
        if let Ok(mut g) = INDEX_MEMO.lock() {
            *g = Some((key, Instant::now(), Arc::new(idx.clone())));
        }
        idx
    })
    .await
    .map_err(|e| format!("索引任务失败：{e}"))
}

// ───────────────────────── 索引进程缓存 ─────────────────────────
//
// 磁盘缓存已按 (size,mtime) 免重解析，但每次调用仍要走一遍目录树 + 逐文件 stat。
// 进程内再 memo 一层：TTL 兜底 + watcher（.bmf 属于库来源通道）/ 本层写操作失效。

const INDEX_TTL: Duration = Duration::from_secs(300);
static INDEX_MEMO: Mutex<Option<(String, Instant, Arc<BmfIndex>)>> = Mutex::new(None);

fn memo_key(list: &[RootSpec]) -> String {
    list.iter()
        .map(|r| r.path.display().to_string())
        .collect::<Vec<_>>()
        .join("|")
}

/// 缓存是否仍可用（纯判据，便于单测反例）。
fn memo_fresh(cached_key: &str, want: &str, age: Duration) -> bool {
    cached_key == want && age <= INDEX_TTL
}

/// watcher 看到 `.bmf` 变化、或本层保存 / 新建成功后调用。
pub fn invalidate_bmf_index() {
    if let Ok(mut g) = INDEX_MEMO.lock() {
        *g = None;
    }
}

fn build_detail(path: String, doc: BmfDoc, mtime_ms: u64) -> BmfDetail {
    let issues = bmf_rules::check_doc(&doc, &path);
    BmfDetail {
        path,
        encoding: serde_json::to_value(doc.encoding)
            .ok()
            .and_then(|v| v.as_str().map(str::to_string))
            .unwrap_or_else(|| "UTF-8".to_string()),
        eol: serde_json::to_value(doc.eol)
            .ok()
            .and_then(|v| v.as_str().map(str::to_string))
            .unwrap_or_else(|| "UNKNOWN".to_string()),
        bom: doc.has_bom,
        size: doc.bytes.len(),
        sha256: bmf_write::sha256(&doc.bytes),
        mtime_ms,
        component: doc.component,
        entities: doc.entities,
        enums: doc.enums,
        relations: doc.relations,
        interfaces: doc.interfaces,
        references: doc.references,
        dependencies: doc.dependencies,
        issues,
        unknown_tags: doc.unknown_tags,
    }
}

/// 解析一份 BMF 并返回语义模型。只读；解析失败时把「哪一行、什么错」原样带回去。
#[tauri::command]
pub async fn bmf_doc_detail(
    state: State<'_, Arc<AppState>>,
    path: String,
) -> Result<BmfDetail, String> {
    let search_roots = semantic_roots(&*state.config.read().await);
    tauri::async_runtime::spawn_blocking(move || read_detail(path, &search_roots))
        .await
        .map_err(|e| format!("读取任务失败：{e}"))?
}

pub(super) fn semantic_roots(cfg: &AppConfig) -> Vec<PathBuf> {
    let mut list = roots(cfg).into_iter().map(|r| r.path).collect::<Vec<_>>();
    if let Ok(home) = nc_home::resolve(cfg.nc_home.as_deref()) {
        list.push(PathBuf::from(home.root));
    }
    list
}

fn read_detail(path: String, search_roots: &[PathBuf]) -> Result<BmfDetail, String> {
    let p = PathBuf::from(&path);
    let mut doc = BmfDoc::open(&p)?;
    crate::bmf_resolve::enrich(&mut doc, search_roots);
    let meta = std::fs::metadata(&p).map_err(|e| format!("读取文件信息失败：{e}"))?;
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    Ok(build_detail(path, doc, mtime_ms))
}

/// 解析一段 BMF 正文（SVN 历史修订、导入预览），不读盘、不写盘。
///
/// `path` 只用于回显与 diff 归属；正文按 UTF-8 解析（历史正文已由 SVN 层转成 UTF-8）。
#[tauri::command]
pub fn bmf_detail_text(path: String, text: String) -> Result<BmfDetail, String> {
    let doc = BmfDoc::from_bytes(PathBuf::from(&path), text.into_bytes())?;
    Ok(build_detail(path, doc, 0))
}

/// 结构校验（只读）。不连库：「已发布库结构」的漂移检查要等用户在数据库页连上测试库再做，
/// 这里不替用户猜。
#[tauri::command]
pub async fn bmf_validate(
    state: State<'_, Arc<AppState>>,
    path: String,
) -> Result<Vec<Issue>, String> {
    let search_roots = semantic_roots(&*state.config.read().await);
    tauri::async_runtime::spawn_blocking(move || {
        let mut doc = BmfDoc::open(Path::new(&path))?;
        crate::bmf_resolve::enrich(&mut doc, &search_roots);
        Ok(bmf_rules::check_doc(&doc, &path))
    })
    .await
    .map_err(|e| format!("校验任务失败：{e}"))?
}

/// 生成 DDL / VO / 注册清单预览（纯内存，不写盘、不执行 SQL）。
#[tauri::command]
pub fn bmf_generate(path: String, entities: Option<Vec<String>>) -> Result<Generation, String> {
    let doc = BmfDoc::open(Path::new(&path))?;
    Ok(bmf_gen::generate(&doc, entities.as_deref().unwrap_or(&[])))
}

/// 解析落盘根：必须在工作区或链接工程内（与写 BMF 同一套白名单），返回
/// canonical 路径（供读写）+ 去 `\\?\` 前缀的展示串（供清单比对与 UI）。
pub(super) async fn safe_root(
    state: &State<'_, Arc<AppState>>,
    raw: &str,
) -> Result<(PathBuf, String), String> {
    let cfg = state.config.read().await;
    let path = safe_write_path(&cfg, raw)?;
    let text = nc_home::strip_verbatim(&path)
        .to_string_lossy()
        .into_owned();
    Ok((path, text))
}

/// 生成中心：一次解析 BMF，产出全部预览（不落盘、不开子进程、不连库）。
///
/// `profile` 为空时按 BMF 的 `gencodestyle` 推导；响应里带回实际生效的配置，
/// 前端第一次打开就能把面板填成「这个组件真实会用的值」。
#[tauri::command]
pub async fn bmf_generate_plan(
    path: String,
    profile: Option<GenProfile>,
    entities: Option<Vec<String>>,
) -> Result<GenPlan, String> {
    // 纯 CPU/IO 活，放到阻塞池：病态组件（5000 属性）也不能占住 IPC 线程。
    tauri::async_runtime::spawn_blocking(move || {
        let t0 = Instant::now();
        let doc = BmfDoc::open(Path::new(&path))?;
        let parse_ms = t0.elapsed().as_secs_f64() * 1000.0;
        let profile = profile.unwrap_or_else(|| GenProfile::from_bmf(&doc));
        let mut plan = bmf_gen_plan::plan(&doc, &profile, entities.as_deref().unwrap_or(&[]));
        plan.timings.parse_ms = parse_ms;
        plan.timings.total_ms += parse_ms;
        Ok(plan)
    })
    .await
    .map_err(|e| format!("生成任务失败：{e}"))?
}

/// 漂移对比：计划产物 vs 上次清单 vs 磁盘。`root` 为空时只看清单（不读盘）。
#[tauri::command]
pub async fn bmf_gen_diff(
    state: State<'_, Arc<AppState>>,
    path: String,
    profile: Option<GenProfile>,
    entities: Option<Vec<String>>,
    root: Option<String>,
) -> Result<DiffResult, String> {
    let t0 = Instant::now();
    let doc = BmfDoc::open(Path::new(&path))?;
    let parse_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let profile = profile.unwrap_or_else(|| GenProfile::from_bmf(&doc));
    let plan = bmf_gen_plan::plan(&doc, &profile, entities.as_deref().unwrap_or(&[]));
    let (root_path, root_text) = match root.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(r) => {
            let (p, t) = safe_root(&state, r).await?;
            (Some(p), t)
        }
        None => (None, String::new()),
    };
    let component = doc.component.name.clone();
    let config_dir = state.config_dir.clone();
    // 换过落盘根（另一个工程）时旧清单不能拿来判「被手改」。
    let manifest = bmf_gen_manifest::load(&config_dir, &component).filter(|m| {
        root_text.is_empty() || m.root.is_empty() || m.root.eq_ignore_ascii_case(&root_text)
    });
    let t1 = Instant::now();
    let items = bmf_gen_manifest::diff(&plan, manifest.as_ref(), root_path.as_deref());
    let t2 = Instant::now();
    Ok(DiffResult {
        items,
        manifest: manifest
            .as_ref()
            .map(|m| serde_json::to_string_pretty(m).unwrap_or_default()),
        timings: Timings {
            parse_ms,
            graph_ms: plan.timings.graph_ms,
            render_ms: plan.timings.render_ms,
            diff_ms: (t2 - t1).as_secs_f64() * 1000.0,
            total_ms: (t2 - t0).as_secs_f64() * 1000.0,
            ..Default::default()
        },
    })
}

/// 新建向导：只预览，不落盘。返回骨架、字段表与自校验结果。
#[tauri::command]
pub fn bmf_scaffold_preview(spec: ScaffoldSpec) -> Result<Scaffold, String> {
    bmf_scaffold::build(&spec)
}

/// 新建向导落盘：目标已存在 → 拒绝；父目录不存在 → 建出来。
/// 这是 M1 唯一的「新增文件」入口，不会改任何已有文件。
#[tauri::command]
pub async fn bmf_scaffold_write(
    state: State<'_, Arc<AppState>>,
    spec: ScaffoldSpec,
    path: String,
) -> Result<String, String> {
    let target = {
        let cfg = state.config.read().await;
        safe_write_path(&cfg, &path)?
    };
    let code = bmf_scaffold::normalize_ident(&spec.code, "组件编码")?;
    check_scaffold_target(&target, &code)?;
    // resolve_safe_path 会返回 Windows verbatim 路径（`\\?\D:\...`）；回传给前端后
    // 与索引里的普通路径比较会失败，自动选中就永远不生效。
    let written = crate::nc_home::strip_verbatim(&target)
        .to_string_lossy()
        .into_owned();
    let scaffold = bmf_scaffold::build(&spec)?;
    let bytes = scaffold.text.into_bytes();
    tauri::async_runtime::spawn_blocking(move || bmf_write::write_new(&target, &bytes))
        .await
        .map_err(|e| format!("写入任务失败：{e}"))??;
    invalidate_bmf_index();
    Ok(written)
}

/// 编辑预览：应用编辑到内存并给出 unified diff，不写盘。
#[tauri::command]
pub fn bmf_edit_preview(path: String, ops: Vec<EditOp>) -> Result<String, String> {
    let doc = BmfDoc::open(Path::new(&path))?;
    let (_, diff) = bmf_write::preview(&doc, &ops)?;
    Ok(diff)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftPreview {
    pub detail: BmfDetail,
    pub diff: String,
    pub base_sha: String,
    pub ops: Vec<EditOp>,
    pub blocking_issues: Vec<Issue>,
}

/// 文档草稿的完整预检：返回稳定 ID、真实投影和差异；不保存任何文件。
#[tauri::command]
pub async fn bmf_draft_preview(
    state: State<'_, Arc<AppState>>,
    path: String,
    ops: Vec<EditOp>,
    expected_sha: String,
) -> Result<DraftPreview, String> {
    let search_roots = semantic_roots(&*state.config.read().await);
    tauri::async_runtime::spawn_blocking(move || {
        let mut doc = BmfDoc::open(Path::new(&path))?;
        let base_sha = bmf_write::sha256(&doc.bytes);
        if base_sha != expected_sha {
            return Err(
                "CONFLICT: 文件已被外部修改（SHA-256 不一致），草稿已保留，请重新加载并核对".into(),
            );
        }
        crate::bmf_resolve::enrich(&mut doc, &search_roots);
        let ops = crate::bmf_transaction::stable_ops(&ops);
        let (bytes, diff) = bmf_write::preview(&doc, &ops)?;
        let mut projected = BmfDoc::from_bytes(PathBuf::from(&path), bytes)?;
        crate::bmf_resolve::carry_definitions(&doc, &mut projected);
        let blocking_issues = bmf_rules::introduced_errors(&doc, &projected, &path);
        Ok(DraftPreview {
            detail: build_detail(path, projected, 0),
            diff,
            base_sha,
            ops,
            blocking_issues,
        })
    })
    .await
    .map_err(|e| format!("草稿预检失败：{e}"))?
}

/// 大模型的原始 XML 按需获取；SHA 不一致时拒绝把旧选择定位到新内容。
#[tauri::command]
pub async fn bmf_node_source(
    path: String,
    id: String,
    expected_sha: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let doc = BmfDoc::open(Path::new(&path))?;
        if bmf_write::sha256(&doc.bytes) != expected_sha {
            return Err("文件已被外部修改，请重新加载后查看源码".into());
        }
        let node = doc.find_node(&id).ok_or("找不到此对象的原始 XML")?;
        if node.end - node.start > 2 * 1024 * 1024 {
            return Err("此对象源码超过 2 MiB，请从文件页查看完整 BMF".into());
        }
        Ok(node.raw(&doc.bytes))
    })
    .await
    .map_err(|e| format!("读取源码失败：{e}"))?
}

/// 编辑保存：确认后的写回。哈希冲突直接拒绝（提示重载），备份失败不写。
///
/// `expected_sha` 是前端打开组件时拿到的 SHA-256。必须在这里比对：`save()` 内部
/// 自己读盘再比，永远「一致」，挡不住「打开后别人改了文件」。
#[tauri::command]
pub async fn bmf_edit_save(
    state: State<'_, Arc<AppState>>,
    path: String,
    ops: Vec<EditOp>,
    expected_sha: Option<String>,
    expected_definitions: Option<std::collections::HashMap<String, String>>,
    strict: Option<bool>,
) -> Result<WriteResult, String> {
    let (target, backup_dir, search_roots) = {
        let cfg = state.config.read().await;
        (
            safe_write_path(&cfg, &path)?,
            state.config_dir.join("bmf_backup"),
            semantic_roots(&cfg),
        )
    };
    tauri::async_runtime::spawn_blocking(move || {
        let current = std::fs::read(&target).map_err(|e| format!("读取 BMF 失败：{e}"))?;
        if let Some(expected) = expected_sha {
            if bmf_write::sha256(&current) != expected {
                return Err(
                    "文件已被外部修改（SHA-256 不一致），请重新加载组件后再保存".to_string()
                );
            }
        }
        let mut doc = BmfDoc::from_bytes(target.clone(), current)?;
        crate::bmf_resolve::enrich(&mut doc, &search_roots);
        if let Some(stamps) = expected_definitions {
            for (id, sha) in stamps {
                if !doc
                    .interfaces
                    .iter()
                    .any(|i| i.id == id && i.external && i.definition_sha == sha)
                {
                    return Err("CONFLICT: 接口定义已被外部修改，请重新预览草稿后保存".into());
                }
            }
        }
        let bytes = bmf_write::apply(&doc, &ops)?;
        if strict.unwrap_or(false) {
            let mut projected = BmfDoc::from_bytes(target, bytes.clone())?;
            crate::bmf_resolve::carry_definitions(&doc, &mut projected);
            let blocking = bmf_rules::introduced_errors(&doc, &projected, &path);
            if !blocking.is_empty() {
                return Err(format!(
                    "草稿新增校验错误，请修正后保存：{}",
                    blocking
                        .iter()
                        .take(5)
                        .map(|i| i.title.as_str())
                        .collect::<Vec<_>>()
                        .join("；")
                ));
            }
        }
        let res = bmf_write::save_applied(&doc, bytes, &backup_dir)?;
        invalidate_bmf_index();
        Ok(res)
    })
    .await
    .map_err(|e| format!("保存任务失败：{e}"))?
}

/// 生成物落盘（M5）：DDL / VO / UPM / 注册清单写到用户指定目录。
///
/// 目标目录必须在工作区或链接工程内；已有文件默认跳过，`overwrite` 时才备份后重写。
/// 不执行 SQL、不改 NC 安装目录。
#[tauri::command]
pub async fn bmf_gen_export(
    state: State<'_, Arc<AppState>>,
    path: String,
    target_dir: String,
    entities: Option<Vec<String>>,
    overwrite: bool,
) -> Result<bmf_export::ExportResult, String> {
    let (target, backup_dir) = {
        let cfg = state.config.read().await;
        (
            safe_write_path(&cfg, &target_dir)?,
            state.config_dir.join("bmf_backup").join("gen"),
        )
    };
    let doc = BmfDoc::open(Path::new(&path))?;
    let gen = bmf_gen::generate(&doc, entities.as_deref().unwrap_or(&[]));
    let files = bmf_export::plan(&gen, &doc.component.name, &doc.component.namespace);
    let target = crate::nc_home::strip_verbatim(&target).to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        bmf_export::write_all(&target, &files, overwrite, &backup_dir)
    })
    .await
    .map_err(|e| format!("写入任务失败：{e}"))?
}

/// F1 跨工程引用扫描：只读，按类全名找 `typeName` / `refModelName`。
/// 扫描范围与左栏索引同一批文件；坏 XML 计入 skipped，不会让整次扫描失败。
#[tauri::command]
pub async fn bmf_references(
    state: State<'_, Arc<AppState>>,
    path: String,
) -> Result<bmf_refs::RefScan, String> {
    let root_paths: Vec<PathBuf> = {
        let cfg = state.config.read().await;
        primary_root(&cfg)?;
        roots(&cfg).into_iter().map(|r| r.path).collect()
    };
    let target = PathBuf::from(path);
    tauri::async_runtime::spawn_blocking(move || {
        let mut files = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for root in root_paths {
            for f in bmf_index::list_bmfs(&root) {
                let norm = f.canonicalize().unwrap_or_else(|_| f.clone());
                if seen.insert(norm) {
                    files.push(f);
                }
            }
        }
        bmf_refs::scan_files(&target, &files)
    })
    .await
    .map_err(|e| format!("扫描任务失败：{e}"))?
}

/// M3 发布探针：只读检查前置条件并生成操作手册，不连库、不发布。
#[tauri::command]
pub async fn bmf_publish_probe(
    state: State<'_, Arc<AppState>>,
    component: String,
    module: String,
    bmf_path: Option<String>,
) -> Result<Probe, String> {
    let home = state.config.read().await.nc_home.clone();
    Ok(bmf_publish::probe(
        home.as_deref(),
        &component,
        &module,
        bmf_path.as_deref(),
    ))
}

/// M6 发布编排计划：官方工具探测、前置检查、步骤顺序、证据模板。只读，不发布。
#[tauri::command]
pub async fn bmf_release_plan(
    state: State<'_, Arc<AppState>>,
    path: String,
    component: String,
    module: String,
) -> Result<bmf_publish::Plan, String> {
    let home = state.config.read().await.nc_home.clone();
    tauri::async_runtime::spawn_blocking(move || {
        Ok(bmf_publish::plan(
            home.as_deref(),
            &component,
            &module,
            Some(&path),
        ))
    })
    .await
    .map_err(|e| format!("生成发布计划失败：{e}"))?
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EvidenceSaved {
    pub path: String,
    pub content: String,
}

/// M6 证据记录：把计划快照与人工结论写成 Markdown，存到 `{config_dir}/bmf_release`。
///
/// 只写应用自己的配置目录；不碰工作区、不碰 NC 安装目录。记录本身**不代表发布已执行**。
#[tauri::command]
pub async fn bmf_release_evidence(
    state: State<'_, Arc<AppState>>,
    path: String,
    component: String,
    module: String,
    result: String,
    operator: String,
    note: String,
) -> Result<EvidenceSaved, String> {
    let (home, dir) = {
        let cfg = state.config.read().await;
        (cfg.nc_home.clone(), state.config_dir.join("bmf_release"))
    };
    tauri::async_runtime::spawn_blocking(move || {
        let plan = bmf_publish::plan(home.as_deref(), &component, &module, Some(&path));
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let content = bmf_publish::evidence_markdown(&plan, now_ms, &result, &operator, &note)?;
        std::fs::create_dir_all(&dir).map_err(|e| format!("创建证据目录失败：{e}"))?;
        let stem = format!(
            "{}-{}",
            bmf_publish::safe_file_stem(&component),
            bmf_publish::utc_stamp_compact(now_ms)
        );
        // 同一秒内连记两次时不要互相覆盖：追加 -2、-3…
        let mut file = dir.join(format!("{stem}.md"));
        let mut n = 2;
        while file.exists() {
            file = dir.join(format!("{stem}-{n}.md"));
            n += 1;
        }
        crate::atomic_file::write_atomic(&file, content.as_bytes())?;
        Ok(EvidenceSaved {
            path: file.to_string_lossy().into_owned(),
            content,
        })
    })
    .await
    .map_err(|e| format!("记录发布证据失败：{e}"))?
}

/// F3 结果：工作区组件 vs NC 安装目录里的同名组件。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NcCompare {
    pub nc_home: String,
    pub component: String,
    /// 工作区文件所在模块（`…/<模块>/METADATA/x.bmf`），用于把同模块候选排前面。
    pub workspace_module: Option<String>,
    pub candidates: Vec<bmf_nchome::Candidate>,
    pub selected: Option<String>,
    /// 选中副本的语义模型；没有候选时为 None。
    pub detail: Option<BmfDetail>,
}

/// F3 NC 安装目录只读对比：按文件名找同名组件，解析后交给前端做结构 diff。
///
/// **只读**：只读 `<NCHOME>/modules/*/METADATA` 下的文件，不写安装目录、不建索引缓存。
/// `install_path` 必须来自上一次返回的候选列表；传任意路径会被拒绝。
#[tauri::command]
pub async fn bmf_nchome_compare(
    state: State<'_, Arc<AppState>>,
    path: String,
    component: String,
    install_path: Option<String>,
) -> Result<NcCompare, String> {
    let home_cfg = state.config.read().await.nc_home.clone();
    let component = component.trim().to_string();
    if component.is_empty() {
        return Err("组件编码为空，先打开一个 BMF".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let home = crate::nc_home::resolve(home_cfg.as_deref())?;
        let root = PathBuf::from(&home.root);
        let workspace_module = bmf_nchome::module_of(Path::new(&path));
        let candidates =
            bmf_nchome::find_candidates(&root, &component, workspace_module.as_deref())?;
        let Some(picked) = bmf_nchome::pick(&candidates, install_path.as_deref())? else {
            return Ok(NcCompare {
                nc_home: home.root,
                component,
                workspace_module,
                candidates,
                selected: None,
                detail: None,
            });
        };
        let file = PathBuf::from(&picked.path);
        let doc = BmfDoc::open(&file)?;
        let mtime_ms = std::fs::metadata(&file)
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        Ok(NcCompare {
            nc_home: home.root,
            component,
            workspace_module,
            candidates,
            selected: Some(picked.path.clone()),
            detail: Some(build_detail(picked.path, doc, mtime_ms)),
        })
    })
    .await
    .map_err(|e| format!("读取 NC 安装目录失败：{e}"))?
}

#[cfg(test)]
mod tests {
    use super::check_scaffold_target;
    use std::path::Path;

    #[test]
    fn 索引memo判据_根集不同或超龄都作废() {
        use super::{memo_fresh, INDEX_TTL};
        use std::time::Duration;
        assert!(memo_fresh("D:/w", "D:/w", Duration::ZERO));
        assert!(memo_fresh("D:/w", "D:/w", INDEX_TTL));
        // 反例：链接工程集变了（键不同）
        assert!(!memo_fresh("D:/w", "D:/w|D:/dep", Duration::ZERO));
        // 反例：超兜底 TTL
        assert!(!memo_fresh(
            "D:/w",
            "D:/w",
            INDEX_TTL + Duration::from_secs(1)
        ));
    }

    #[test]
    fn 失效入口真的清掉memo() {
        use super::{invalidate_bmf_index, BmfIndex, INDEX_MEMO};
        use std::sync::Arc;
        use std::time::Instant;
        let dummy = BmfIndex {
            entries: vec![],
            roots: vec![],
            warnings: vec![],
            elapsed_ms: 0,
            cached: 0,
        };
        *INDEX_MEMO.lock().unwrap() = Some(("D:/w".to_string(), Instant::now(), Arc::new(dummy)));
        invalidate_bmf_index();
        assert!(INDEX_MEMO.lock().unwrap().is_none());
    }

    /// 索引范围走**工作区清单**（v2：显式导入的成员 + 主工程，不自动扫目录）
    /// 而不是 `.classpath` 闭包（设计稿 v4 §7）：主工程一条 `/X` 引用都没写时，
    /// 闭包里只有它自己，同级工程会整段消失。
    #[test]
    fn roots_含同级工程且主工程第一() {
        use crate::config::AppConfig;
        let temp = tempfile::tempdir().unwrap();
        for name in ["newar", "EyePortal"] {
            let dir = temp.path().join(name);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join(".project"), b"<projectDescription/>").unwrap();
        }
        // 没导入的目录不是显示工程，不该占一个根（v2：`.project` 只是导入候选
        // 判据，用户不点就不进清单）
        std::fs::create_dir_all(temp.path().join("notes")).unwrap();
        let cfg = AppConfig {
            workspace_root: Some(temp.path().join("newar").to_string_lossy().into_owned()),
            project_members: Some(vec![crate::config::ProjectMemberConfig {
                name: "EyePortal".to_string(),
                path: temp.path().join("EyePortal").to_string_lossy().into_owned(),
            }]),
            ..Default::default()
        };
        let list = super::roots(&cfg);
        let paths: Vec<String> = list
            .iter()
            .map(|r| r.path.to_string_lossy().into_owned())
            .collect();
        assert_eq!(paths.len(), 2, "{paths:?}");
        assert!(paths[0].ends_with("newar"), "{paths:?}");
        assert_eq!(list[0].origin, "工作区");
        // 同级工程的 origin 用工程名：前端按它分组，用户认的是名字不是路径
        assert!(paths[1].ends_with("EyePortal"), "{paths:?}");
        assert_eq!(list[1].origin, "EyePortal");
    }

    /// 没开工作区时 roots 是空集而不是半份数据：调用方各自决定报错还是按空继续。
    #[test]
    fn roots_没有工作区时返回空() {
        use crate::config::AppConfig;
        assert!(super::roots(&AppConfig::default()).is_empty());
    }

    #[test]
    fn scaffold_target_must_be_metadata_dir_and_match_code() {
        assert!(check_scaffold_target(Path::new("D:/w/uapbd/METADATA/demo.bmf"), "demo").is_ok());
        // 索引目录名与扩展名按 Windows 口径大小写不敏感
        assert!(check_scaffold_target(Path::new("D:/w/uapbd/metadata/DEMO.BMF"), "demo").is_ok());
        assert!(
            check_scaffold_target(Path::new("D:/w/uapbd/demo.bmf"), "demo")
                .unwrap_err()
                .contains("METADATA")
        );
        assert!(
            check_scaffold_target(Path::new("D:/w/uapbd/METADATA/demo.xml"), "demo")
                .unwrap_err()
                .contains(".bmf")
        );
        assert!(
            check_scaffold_target(Path::new("D:/w/uapbd/METADATA/other.bmf"), "demo")
                .unwrap_err()
                .contains("组件编码")
        );
    }
}
