//! SVN 命令层：改动列表、差异、历史、blame、提交、更新、撤销、冲突处理、已审标记。
//!
//! 三条约定（与 server_cmds 同一套）：
//! 1. **所有桥调用都在 `spawn_blocking` 里**。全量 status 在这台机器上要 7.6 秒，
//!    放在 async 线程上等于把整个 IPC 队列钉死。
//! 2. **不缓存状态**。改动列表每次真扫——SVN 的「改动」随时会被 Eclipse、命令行改掉，
//!    缓存只会给出过期结论；界面靠轮询节流（窗口隐藏时停）而不是靠缓存。
//! 3. **写操作前先备份**。revert 是唯一无法从 SVN 恢复的操作，先把文件拷到
//!    `<工作副本上一级>/.ncforge-revert-<时间戳>/` 再动手（落点见 `backup_root`，
//!    这些目录的盘点与清理见 `svn_backup` 与 `svn_housekeeping`）。

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::app_error::AppError;
use crate::config::AppConfig;
use crate::security::path::{display_path, resolve_safe_path};
use crate::state::AppState;
use crate::svn_backup;
use crate::svn_bridge::{self, Bridge};
use crate::svn_cred;
use crate::svn_review::{self, ReviewMark, ReviewStore};
use crate::svn_status_cache::{self, StatusCache};
use crate::svn_view::{self, ChangeItem, ChangesView, RawEntry};
use crate::workspace;

/// status 超时：实测全量 7.6 秒，给 4 倍余量应付别人机器上的杀软扫描。
const T_STATUS: Duration = Duration::from_secs(180);
/// 单文件操作（diff/blame/log）通常毫秒级，但首次要连服务器。
pub(super) const T_NET: Duration = Duration::from_secs(90);
/// 提交、更新可能搬大量数据。
const T_WRITE: Duration = Duration::from_secs(600);

// ───────────────────────── DTO ─────────────────────────

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SvnInfo {
    pub root: String,
    /// 工作副本对应的仓库 URL。
    pub url: String,
    pub repository_root: String,
    /// 工作副本根的版本号。
    pub revision: i64,
    pub host: String,
    /// 用户名（配置里存的优先，其次 SVN 缓存里的）。
    pub user: Option<String>,
    /// 有没有可用的密码（false 时界面要引导输入）。
    pub has_password: bool,
    /// `saved`（我们自己存的）/ `svn-cache`（复用 Eclipse 的）/ `none`。
    pub credential_source: String,
    /// 桥进程是否活着（用于「桥已退出，将自动重启」提示）。
    pub bridge_alive: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusResult {
    pub changes: ChangesView,
    /// 桥扫过的条目数（含 normal，不含被忽略的）。
    pub scanned: i64,
    pub generated_at_ms: u64,
    pub has_conflict: bool,
    /// 已审标记（只含仍然有效的：文件没被改过）。前端还要拿它和当前 revision 比。
    pub reviewed: Vec<String>,
    /// 本次扫描中仍有改动、但审查依据已失效的路径。
    pub review_outdated: Vec<String>,
    /// 这一轮是不是增量：只重扫了脏模块，其余沿用上一轮结果。
    ///
    /// 多工程聚合口径：**任一个**根走了全量就是 `false`（那一轮确实全扫了）；
    /// 全部根都走缓存 / 增量才是 `true`。
    pub incremental: bool,
    /// 这一轮实际扫了几个模块（`Cached` 即一个模块都没脏时为 0）。多工程 = 各根之和。
    pub modules_scanned: usize,
    /// 本轮扫描的纪元（进程内自增）。流式上屏的单元事件带同一个号：
    /// 前端据此丢掉「比已应用结果更旧」的扫描残余，并把新纪元的第一个单元
    /// 当作重新开始累加的信号。没有进行中的扫描时也会占一个号（Cached 走法）。
    pub epoch: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffResult {
    /// 仓库里的 BASE 内容；新增文件为空串。
    pub base_text: String,
    /// 磁盘上的当前内容（已按检测出的编码解码成 `\n` 文本）。
    pub working_text: String,
    pub encoding: String,
    pub eol: String,
    /// BASE 不存在（未纳管/新增文件），界面显示「整份都是新增」。
    pub base_empty: bool,
    /// 工作副本相对 BASE 的字节数差，纯展示用。
    pub base_size: u64,
    pub working_size: u64,
    /// 文件在编辑器里是否可编辑（MIXED 换行或无法无损往返时为 false）。
    pub editable: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitResult {
    pub revision: i64,
    pub author: String,
    pub added: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateResult {
    pub revision: i64,
    pub added: Option<u64>,
    pub deleted: Option<u64>,
    pub modified: Option<u64>,
    pub skipped: Option<u64>,
}

#[derive(Debug, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteStatus {
    pub revision: i64,
    pub base_revision: i64,
    pub total: u64,
    pub overlap: u64,
    pub entries: Vec<RemoteChange>,
}

#[derive(Debug, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteChange {
    pub relative_path: String,
    pub repository_path: String,
    pub kind: String,
    pub base_revision: i64,
    pub directory: bool,
    pub overlap: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveResult {
    /// 冲突临时文件（`.mine` / `.rN`）的备份目录；没有可备份的文件时为 None。
    pub backup_dir: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RevertResult {
    pub count: usize,
    /// 备份目录（界面告诉用户「后悔药在哪」）。多工程：一批撤销可能横跨多个
    /// 工作副本，按各自的根备份；同根的目标仍然只有一个目录。
    pub backup_dirs: Vec<String>,
}

// ───────────────────────── 内部工具 ─────────────────────────

/// 资源目录候选：外部资源包（按需下载安装）在前，安装包资源（v0.1.0 及以前的
/// 旧安装兜底）随后，开发树的 `src-tauri/resources` 最后。
fn resource_dirs(app: &AppHandle, config_dir: &Path) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(dir) =
        crate::resource_pack::active_dir(config_dir, crate::resource_pack::PACK_SVNKIT)
    {
        dirs.push(dir);
    }
    if let Ok(dir) = app.path().resource_dir() {
        dirs.push(dir.join("svnkit"));
    }
    dirs.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/svnkit"));
    dirs
}

/// 取（或建）桥。java 路径变了（换了 NC home）**或组件版本变了**就重建。
///
/// 只比 java 路径是不够的：桥进程全程握着自己的 classpath，jar 升级（组件下载换包）
/// 后旧 JVM 仍然跑旧 class，必须重启应用才生效——而升级正是「刚点完更新组件」的时刻，
/// 用户会以为新版本没起作用。所以连 jar 列表一起比。
pub(super) fn bridge_for(
    app: &AppHandle,
    state: &AppState,
    cfg: &AppConfig,
) -> Result<Arc<Bridge>, String> {
    let home = crate::nc_home::resolve(cfg.nc_home.as_deref())?;
    let java = PathBuf::from(&home.java);
    let (mut jars, _) = svn_bridge::find_jars(&resource_dirs(app, &state.config_dir)).ok_or_else(|| {
        "找不到 SVN 组件（ncsvn.jar / svnkit.jar）。请点击下载按钮，或到设置 → 维护 → 组件与更新下载，然后重新扫描".to_string()
    })?;
    // The installed dependency pack can outlive an app update. Use the bridge shipped
    // with the app so new commands still work with the existing SVNKit dependency jars.
    let bundled = app
        .path()
        .resource_dir()
        .ok()
        .map(|dir| dir.join("svnkit/ncsvn.jar"));
    let development = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/svnkit/ncsvn.jar");
    let protocol_jar = if cfg!(debug_assertions) && development.is_file() {
        Some(development)
    } else {
        bundled
    };
    if let Some(bridge) = protocol_jar.filter(|path| path.is_file()) {
        jars[0] = bridge;
    }
    let cfg_dir = state.config_dir.join("svn");
    svn_bridge::ensure_dir(&cfg_dir)?;

    let mut guard = state.svn.lock().map_err(|_| "SVN 桥状态异常".to_string())?;
    if let Some(existing) = guard.as_ref() {
        if existing.env().java == java && existing.env().jars == jars {
            return Ok(existing.clone());
        }
        existing.shutdown();
    }
    let bridge = Arc::new(Bridge::new(svn_bridge::env(java, jars, cfg_dir)));
    *guard = Some(bridge.clone());
    Ok(bridge)
}

/// 凭据解析结果。
enum Cred {
    /// 用户名 + 密码都能拿到。
    Full {
        user: String,
        pass: String,
        source: &'static str,
    },
    /// 只有用户名（SVN 缓存里没存密码），需要用户补一次。
    UserOnly { user: String },
    /// 什么都没有。
    None,
}

/// 先看自己存的，再看用户的 SVN 缓存。**顺序不能反**：用户在我们这里输过密码，
/// 就应该用那份（他可能特意为工作台设了不同的账号）。
fn lookup_cred(cfg: &AppConfig, host: &str) -> Cred {
    if let (Some(user), Some(pw)) = (cfg.svn_user.as_deref(), cfg.svn_password_dpapi.as_deref()) {
        // 解不开（换了用户/机器、钥匙串被拒）：当作没存过，往下去翻 SVN 自己的缓存
        if let Ok(pass) = svn_cred::secret::open(pw) {
            return Cred::Full {
                user: user.to_string(),
                pass,
                source: "saved",
            };
        }
    }
    let Some(dir) = svn_cred::user_auth_dir() else {
        return Cred::None;
    };
    let Some(rec) = svn_cred::find_cached(&dir, host) else {
        return Cred::None;
    };
    let Some(user) = rec.username.clone() else {
        return Cred::None;
    };
    if let (Some(enc), Some(kind)) = (rec.password.as_deref(), rec.passtype.as_deref()) {
        if kind == "wincrypt" {
            if let Some(raw) = svn_cred::b64_decode(&String::from_utf8_lossy(enc)) {
                if let Ok(plain) = svn_cred::dpapi_unprotect(&raw) {
                    if let Ok(pass) = String::from_utf8(plain) {
                        return Cred::Full {
                            user,
                            pass,
                            source: "svn-cache",
                        };
                    }
                }
            }
        }
    }
    Cred::UserOnly { user }
}

/// 本地 info（不联网）：拿 URL / 版本 / host。凭据缺失也能跑。
pub(super) fn wc_info(bridge: &Bridge, root: &Path) -> Result<SvnInfo, String> {
    let root_s = root.display().to_string();
    let v = bridge
        .call("info", &[&root_s], T_NET)
        .map_err(|e| e.message)?;
    let url = v["url"].as_str().unwrap_or("").to_string();
    Ok(SvnInfo {
        root: root_s,
        host: svn_cred::host_of(&url),
        repository_root: v["root"].as_str().unwrap_or("").to_string(),
        url,
        revision: v["revision"].as_i64().unwrap_or(-1),
        user: None,
        has_password: false,
        credential_source: "none".to_string(),
        bridge_alive: true,
    })
}

/// 网络操作前把凭据喂给桥。没有可用密码时返回 `code = "auth"` 的错误，
/// 前端据此弹登录框（而不是显示「命令失败」）。
pub(super) fn ensure_auth(
    bridge: &Bridge,
    cfg: &AppConfig,
    host: &str,
) -> Result<(String, &'static str), String> {
    match lookup_cred(cfg, host) {
        Cred::Full { user, pass, source } => {
            bridge
                .call("auth", &[&user, &pass], T_NET)
                .map_err(|e| split_code_label(e.code, e.message))?;
            Ok((user, source))
        }
        Cred::UserOnly { user } => Err(format!(
            "auth|SVN 账号 {user} 已找到，但密码没有缓存，请在这里输一次"
        )),
        Cred::None => Err("auth|需要 SVN 账号密码".to_string()),
    }
}

pub(super) fn root_of(cfg: &AppConfig) -> Result<PathBuf, String> {
    cfg.workspace_root
        .as_deref()
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| "还没有选择工作区（先在文件页打开一个工程根目录）".to_string())
}

/// 多工程根集合（v2，2026-11-24 拍板）：`workspace_projects::merge` 的口径——
/// `.classpath` 闭包 + 用户导入清单（导入序）+ 主工程兜底。SVN 的路径判据、
/// `expected_root` 校验、目标根解析都按这个集合走；**没有「当前工程」单一根**。
///
/// 与 `workspace_allowlist::allowed_project_roots` 同一口径，但同步、吃 `cfg`：
/// svn_cmds 的命令模式是「取 cfg → spawn_blocking → 在阻塞线程里调桥」，
/// 那边是 async 读 state 的版本（给前端命令用）。
///
/// 返回的根都 canonicalize 过：与 `resolve_safe_path` 的返回值同一空间，
/// 后面的 `starts_with` 最长匹配才判得准（大小写 / 尾斜杠 / 符号链接都对不上的话，
/// 会把明明在清单里的路径判成「不在任何工程里」）。
pub(super) fn roots_of(cfg: &AppConfig) -> Result<Vec<PathBuf>, String> {
    let primary = root_of(cfg)?;
    let overrides = crate::eclipse_cp::active_overrides(&cfg.linked_overrides);
    let members = cfg.project_members.clone();
    let mut roots: Vec<PathBuf> = Vec::new();
    // working_set 传 None：SVN 计数/提交判据要覆盖显示集合里的每个工程，不跟工作集筛
    let workspace =
        crate::workspace_projects::workspace_dir_of(&primary, cfg.workspace_dir.as_deref());
    for p in crate::workspace_projects::merge(
        &primary,
        &overrides,
        members.as_deref(),
        None,
        workspace.as_deref(),
    ) {
        let Some(root) = p.root else { continue };
        push_root(&mut roots, PathBuf::from(root));
    }
    // 兜底：merge 一个根都没给出来（配置目录不存在等）时至少保留主工程原值，
    // 后面的报错文案与旧版一致。
    if roots.is_empty() {
        push_root(&mut roots, primary);
    }
    Ok(roots)
}

/// 入栈一个根：canonicalize（解符号链接 / 统一大小写）后按路径去重。
/// canonicalize 失败（目录不在盘上）时保留原值——`resolve_safe_path` 会再
/// canonicalize 一次并给出「无法解析白名单根目录」的明确错误，这里不提前拒。
fn push_root(roots: &mut Vec<PathBuf>, root: PathBuf) {
    let root = std::fs::canonicalize(&root)
        .map(|p| crate::nc_home::strip_verbatim(&p))
        .unwrap_or(root);
    if !roots.contains(&root) {
        roots.push(root);
    }
}

/// 路径归一化：分隔符与大小写不敏感、去尾斜杠（与 `workspace_projects::same_root` 同口径）。
fn norm_root(path: &str) -> String {
    path.replace('\\', "/").trim_end_matches('/').to_lowercase()
}

/// 写动作 / 查询的目标根：`expected` 给了就校验它**仍在导入清单里**并用它；
/// 没给（旧调用方 / 首帧）用主工程。v2 之后「目标工程」是显式入参，
/// 不再有隐含的「当前工程」身份。
pub(super) fn target_root(cfg: &AppConfig, expected: &Option<String>) -> Result<PathBuf, String> {
    let Some(want) = expected else {
        return root_of(cfg);
    };
    let wanted = norm_root(want);
    roots_of(cfg)?
        .into_iter()
        .find(|r| norm_root(&display_path(r)) == wanted)
        .ok_or_else(|| {
            "该工程已不在导入清单里（或不是已导入的工程），操作没有执行，请回到来源工程重新检查"
                .to_string()
        })
}

/// 前端捕获发起动作的工程；IPC 排队期间导入清单变化时不能把写动作应用到
/// 已经不是成员的根上。v2：`expected` 在清单里就放行——没有「当前工程」身份，
/// 任何一个成员的根都是合法目标。
fn validate_expected_root(cfg: &AppConfig, expected: &Option<String>) -> Result<(), String> {
    target_root(cfg, expected).map(|_| ())
}

/// 白名单校验（多根，v2）：请求路径必须落在**某一个**工程根之下，返回
/// `(所属根, 解析后的路径)`。根互相嵌套时取**最长**匹配——`pminv` / `aim` /
/// `bill` 三个工程都可能有 `<root>/pminv/...` 同名目录，按短根归位会把文件
/// 算到另一个工程的 wc 上（提交时串库、备份落错位置）。
///
/// 同步实现，但**所有调用点都已在 `spawn_blocking` 内**（本文件的命令模式就是
/// 「取 cfg → spawn_blocking → 在里面调桥」），所以这是对的。要在这里新增调用点时
/// 必须保持在阻塞线程里；命令体（async）上要做校验请用 `resolve_safe_path_async`。
pub(super) fn safe_path(cfg: &AppConfig, requested: &str) -> Result<(PathBuf, PathBuf), String> {
    let roots = roots_of(cfg)?;
    let root_strings: Vec<String> = roots.iter().map(|r| display_path(r)).collect();
    let resolved =
        crate::nc_home::strip_verbatim(&resolve_safe_path(requested, &root_strings, &[], true)?);
    // 所属根：roots 与 resolved 都已 canonicalize，直接最长匹配。
    // resolve_safe_path 已经验过「在某个根之下」，这里找不到只能是内部不一致。
    let root = roots
        .iter()
        .filter(|r| resolved.starts_with(r))
        .max_by_key(|r| r.as_os_str().len())
        .cloned()
        .ok_or_else(|| "路径不在任何已导入的工程里".to_string())?;
    Ok((root, resolved))
}

/// 只要路径、不关心归属根的调用方（审查标记、历史 / blame 的桥入参）。
pub(super) fn safe_file(cfg: &AppConfig, requested: &str) -> Result<PathBuf, String> {
    safe_path(cfg, requested).map(|(_, path)| path)
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn mtime_ms(path: &Path) -> Option<u64> {
    let md = std::fs::metadata(path).ok()?;
    let t = md.modified().ok()?;
    Some(t.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64)
}

/// 备份目录：`<工作副本上一级>/.ncforge-<tag>-<ts>`；工作副本根是盘符根时落到配置目录。
///
/// 故意不放在工作副本里面：那是 SVN 和 Eclipse 都盯着的目录，凭空多一个
/// 未纳管目录会进改动列表，也可能被别的客户端「提交全部」顺手带上。
/// 放上一级既在工程旁边好找，又不进仓库。
fn backup_root(root: &Path, config_dir: &Path, tag: &str, ts: u64) -> PathBuf {
    let root_clean = crate::nc_home::strip_verbatim(root);
    match root_clean.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => {
            parent.join(format!(".ncforge-{tag}-{ts}"))
        }
        _ => config_dir.join(format!("{tag}-{ts}")),
    }
}

// ───────────────────────── 命令 ─────────────────────────

/// 工作副本概况 + 凭据状态。界面进页先调它。
///
/// v2 多工程：`expected_root` 给了就按那个工程问（必须还在导入清单里）；
/// 没给 = 主工程（旧行为 / 首帧）。「目标工程」从此是显式入参。
#[tauri::command]
pub async fn svn_info(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    expected_root: Option<String>,
) -> Result<SvnInfo, String> {
    let cfg = state.config.read().await.clone();
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let root = target_root(&cfg, &expected_root)?;
        let bridge = bridge_for(&app, &st, &cfg)?;
        let mut info = wc_info(&bridge, &root)?;
        match lookup_cred(&cfg, &info.host) {
            Cred::Full { user, source, .. } => {
                info.user = Some(user);
                info.has_password = true;
                info.credential_source = source.to_string();
            }
            Cred::UserOnly { user } => {
                info.user = Some(user);
                info.credential_source = "svn-cache".to_string();
            }
            Cred::None => {}
        }
        info.bridge_alive = bridge.alive();
        Ok(info)
    })
    .await
    .map_err(|e| format!("取 SVN 信息失败: {e}"))?
}

/// 扫描改动。构建产物也一并返回（带 `ignored` 标记），由界面决定显不显示——
/// 让后端按界面开关重扫一遍，等于点一下「显示全部」等 7.6 秒。
///
/// **多工程（v2）**：按 `roots_of` 的每个根各扫一遍（桥单线程，只能串行），
/// 结果按工程分组回传，条目带所属工程根。
///
/// **增量**：`force=false` 时按根各自决策——优先复用本进程上一轮的结果，只重扫
/// `svn_status_cache` 记下来的脏模块（详见那一坨注释）。`force=true` 走全量：
/// 提交预检、更新 / 提交 / 撤销之后的复核都必须看到盘上的真实情况，这里省下的
/// 几秒钟换一个「漏提交的文件」不值。
///
/// 进度走 `call_with_progress`：桥按一级目录推，一个模块一次。以前按「每 300 条目」
/// 推，而 `reportAll=false` 只回改动条目（实测 199 条），整场触发 0 次，界面
/// 十几秒里没有任何动静。
#[tauri::command]
pub async fn svn_status(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    force: Option<bool>,
) -> Result<StatusResult, String> {
    let cfg = state.config.read().await.clone();
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        scan_status(&app, &st, &cfg, force.unwrap_or(false))
    })
    .await
    .map_err(|e| format!("扫描改动失败: {e}"))?
}

/// 一轮扫描的三种走法（按根各自决策，见 [`plan_for`]）。
enum ScanPlan {
    /// 全量：没有可用缓存，或 dirty 集合不可信。
    Full,
    /// 只重扫这些模块，其余沿用缓存。
    Only(BTreeSet<String>),
    /// 一个模块都没脏：直接拿缓存当结论（0 秒）。
    Cached,
}

/// 一个根这一轮怎么扫。与旧单根版同口径，只是「缓存」变成按根取。
fn plan_for(
    cached: Option<&svn_status_cache::RootStatus>,
    dirty: Option<&svn_status_cache::DirtyView>,
) -> ScanPlan {
    match (cached, dirty) {
        (Some(_), Some(d)) => match &d.modules {
            Some(m) if m.is_empty() => ScanPlan::Cached,
            Some(m) => ScanPlan::Only(m.clone()),
            None => ScanPlan::Full,
        },
        // 没缓存（第一次 / force / 上次运行留下的）或脏集合不可信
        _ => ScanPlan::Full,
    }
}

/// 桥一次 status 的返回。
struct BridgeStatus {
    scanned: i64,
    /// 本次实际扫过的模块名（`""` = 工作副本根那一层）。
    modules: Vec<String>,
    entries: Vec<RawEntry>,
}

/// 同一时刻只允许一个扫描在跑。
///
/// 预热在后台扫的时候用户点开版本控制页，两边会各起 8 个线程扫同一个工作副本——
/// 实测 16 线程抢磁盘会让两个都变慢，而第二个扫描的结论和第一个没有区别。
/// 后到的那个阻塞等前者结束，然后按增量走（通常 0 秒）。
static SCAN_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// 扫描纪元：每次 `scan_status` 调用（含 Cached 走法）取一个号，单调递增。
///
/// 流式上屏靠它区分「进行中的扫描」和「已经被新结果取代的旧扫描」：单元事件
/// 带 epoch 推出，最终结果也带 epoch 返回，前端只认比自己已应用的结果更新的
/// 那一轮。有 SCAN_LOCK 串行化，旧扫描的残余事件理论上到不了新结果之后，
/// 但锁是实现细节，契约不能建立在它上面。
static SCAN_EPOCH: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn next_scan_epoch() -> u64 {
    SCAN_EPOCH.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1
}

/// 扫描改动（多工程，v2）：按 `roots_of` 的每个根各扫一遍，按工程分组回传。
///
/// **增量按根各自决策**：主工程脏了只重扫主工程，链接工程一个字节都不碰；
/// 反过来同理。三条安全底线（跨进程缓存不可信 / 丢过事件必须全量 / 提交预检
/// 永远全量）在 `svn_status_cache` 的注释里，这里只是按根执行。
///
/// 桥是单线程 readLine，多根只能**串行**——并行调桥等于自己把队列堵死。
fn scan_status(
    app: &AppHandle,
    st: &Arc<AppState>,
    cfg: &AppConfig,
    force: bool,
) -> Result<StatusResult, String> {
    // 中毒恢复而非 unwrap：一次 panic 不该让之后的每次扫描都失败
    let _one_at_a_time = SCAN_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let epoch = next_scan_epoch();
    let roots = roots_of(cfg)?;
    let bridge = bridge_for(app, st, cfg)?;
    // 只扫真的是工作副本的根：导入的工程可能还没 checkout、目录可能已经没了。
    // 为没有 .svn 的目录起一次桥调用只会换来一句 wc 错误，把整页带崩。
    let wc_roots: Vec<PathBuf> = roots
        .into_iter()
        .filter(|r| r.join(".svn").is_dir())
        .collect();
    if wc_roots.is_empty() {
        return Err("没有工程在 SVN 版本控制下（导入的工程根下都没有 .svn）".to_string());
    }
    // 上一轮的结果：只有「本进程写的」才敢用。跨进程复用会把应用关着期间在
    // Eclipse / 命令行里做的改动藏起来。
    let mut cache = if force {
        StatusCache::new_empty()
    } else {
        svn_status_cache::load(&st.config_dir)
            .filter(|c| c.session_ok())
            .unwrap_or_else(StatusCache::new_empty)
    };

    let now = now_ms();
    let mut scanned = 0i64;
    let mut modules_scanned = 0usize;
    // 有没有根走了全量（有 = 这一轮不是「只重扫脏模块」）。
    let mut any_full = false;
    // 有没有根真的扫了（没有 = 全部走缓存，不用落盘）。
    let mut any_scanned = false;
    // 报给界面的「扫描于」：取各根里**最旧**的那个。任一根是缓存结论时就报它
    // 真正扫过的时间——报 now 会让「5 分钟前」显示成「刚刚」，FreshnessBadge
    // 的陈旧变色永远不触发（启动预热之后这条路径是常态，不修就等于一直在骗人）。
    let mut generated_at = u64::MAX;
    let mut per_root: Vec<(PathBuf, Vec<RawEntry>)> = Vec::new();
    for root in &wc_roots {
        let root_s = crate::nc_home::strip_verbatim(root).display().to_string();
        // 第一次见到的根（导入的新工程 / watcher 覆盖不到的链接工程）先登记：
        // 没登记过 = 「没人盯着它」= 不敢信「没脏」，第一轮必须全量。登记过的不动，
        // 否则已进入增量节奏的根每次刷新都被打回全量。
        svn_status_cache::ensure_watched(root);
        // 起点序号无论如何都要取：全量扫完之后要靠它把「脏集合不可信」清成可信，
        // 不然第一次全量之后会永远停在「必须全量」。
        let dirty = if force {
            None
        } else {
            Some(svn_status_cache::dirty_snapshot(root))
        };
        let plan = plan_for(
            if force {
                None
            } else {
                cache.root_status(&root_s)
            },
            dirty.as_ref(),
        );
        let mut root_cache = if force {
            svn_status_cache::RootStatus::new(now)
        } else {
            cache
                .root_status(&root_s)
                .cloned()
                .unwrap_or_else(|| svn_status_cache::RootStatus::new(now))
        };
        match &plan {
            // 一个模块都没脏：cache 里就是结论，一个字节都不用扫
            ScanPlan::Cached => {
                generated_at = generated_at.min(root_cache.generated_at_ms);
            }
            ScanPlan::Full => {
                let got = fetch_status(app, &bridge, root, epoch, None)?;
                scanned += got.scanned;
                modules_scanned += got.modules.len();
                root_cache.replace(&by_module(root, &got), now);
                generated_at = generated_at.min(now);
                any_full = true;
                any_scanned = true;
            }
            ScanPlan::Only(wanted) => {
                // 增量只重扫脏模块。先把缓存里的完整清单推上屏：否则刷新途中列表
                // 「只剩脏模块」，用户会以为其余改动消失了。随后每个脏模块的新条目
                // 按路径盖掉这里的旧条目（前端合并时按根+模块去重），最终结果再整份换规范序。
                let cached = root_cache.flatten();
                if !cached.is_empty() {
                    let _ = app.emit(
                        "svn-scan-unit",
                        serde_json::json!({
                            "epoch": epoch,
                            "root": &root_s,
                            "module": "",
                            "items": svn_view::items_for(root, &cached),
                        }),
                    );
                }
                let got = fetch_status(app, &bridge, root, epoch, Some(wanted))?;
                scanned += got.scanned;
                modules_scanned += got.modules.len();
                root_cache.merge(wanted, &by_module(root, &got), now);
                // 增量只碰脏模块：整目录改名 / 删除时旧名字不会出现在任何一次请求里，
                // 不清掉就会留一个「已经不存在的模块」挂在改动列表上
                root_cache.prune_missing(root);
                generated_at = generated_at.min(now);
                any_scanned = true;
            }
        }
        if let Some(d) = &dirty {
            svn_status_cache::settle(root, d.point);
        }
        let flat = root_cache.flatten();
        cache.roots.insert(root_s, root_cache);
        per_root.push((root.clone(), flat));
    }
    if any_scanned {
        svn_status_cache::save(&st.config_dir, &cache);
    }

    let refs: Vec<(&Path, &[RawEntry])> = per_root
        .iter()
        .map(|(r, v)| (r.as_path(), v.as_slice()))
        .collect();
    let changes = svn_view::build_changes_multi(&refs);
    let has_conflict = changes
        .groups
        .iter()
        .flat_map(|g| g.items.iter())
        .any(|i| i.letter == "C");
    // 每个条目的 BASE 版本号：已审标记的 revision 维度就靠它（见 `valid_marks`）
    let mut revisions = HashMap::new();
    for g in &changes.groups {
        for it in &g.items {
            revisions.insert(svn_review::key_of(Path::new(&it.path)), it.revision);
        }
    }
    let store = ReviewStore::load(&st.config_dir);
    let reviewed = svn_review::valid_marks(&store, &revisions);
    let reviewed_keys: std::collections::HashSet<_> = reviewed.iter().collect();
    let review_outdated = store
        .marks
        .keys()
        .filter(|key| revisions.contains_key(*key) && !reviewed_keys.contains(*key))
        .cloned()
        .collect();
    Ok(StatusResult {
        changes,
        scanned,
        generated_at_ms: if generated_at == u64::MAX {
            now
        } else {
            generated_at
        },
        has_conflict,
        reviewed,
        review_outdated,
        // 任一根全量过，这一轮就不是「只重扫脏模块」
        incremental: !any_full,
        modules_scanned,
        epoch,
    })
}

/// 预热启动多久之后开始扫。
///
/// 不立刻扫：首屏渲染、类索引、类型索引都在同一块盘上，svn 这次全量要遍历两万多个
/// 文件，挤进去只是让两边都慢。也不拖太久：用户很可能开机就直奔版本控制页。
const SVN_WARMUP_DELAY_SECS: u64 = 8;

/// 版本控制页的扫描预热：启动 / 切工作区后在后台先扫一遍。
///
/// 冷缓存的一次全量在 22431 个文件的工作副本上要 8.5 秒（format 10 每个目录一份
/// `.svn`，只能逐目录 stat）。等用户点开版本控制页才开始扫，他就得盯着空白等 8.5 秒。
/// 这里在启动后安静地扫一遍，结论落进 `svn_status_cache`；用户点进去时缓存可用、
/// 脏集合为空，直接返回上一轮结论（0 秒）。
///
/// 多工程：扫**每一个**是工作副本的已导入工程（方案 B6「启动全扫一次」）。
/// `force=false` 就够：重启后缓存跨进程不可信，第一轮本来就是全量；而全量之后
/// `settle` 会把脏集合置成可信，用户点进页面直接走缓存。传 `force=true` 反而
/// 跳过 settle，用户第一次点进去还要再全量扫一遍。
///
/// 三条边界：
/// - 一个 `.svn` 都没有直接退出：普通目录不值得为它起一次 JVM。
/// - 失败只记日志：预热失败不该在界面上留下任何痕迹，版本页自己会重扫。
/// - 跟随 `prewarm_index` 总开关：关掉后台预热的人不想让这些任务占盘。
pub fn spawn_prewarm_svn(app: AppHandle, state: Arc<AppState>) {
    tauri::async_runtime::spawn(async move {
        let cfg = state.config.read().await.clone();
        if !cfg.prewarm_index {
            return;
        }
        let Ok(roots) = roots_of(&cfg) else {
            return;
        };
        if !roots.iter().any(|r| r.join(".svn").is_dir()) {
            return;
        }
        tokio::time::sleep(Duration::from_secs(SVN_WARMUP_DELAY_SECS)).await;
        // 睡醒之后工作区 / 导入清单可能已经变了：拿旧配置给旧根预热只会白扫，
        // 重新读一份（顺带覆盖「这 8 秒里导入了新工程」的情况）。
        let cfg = state.config.read().await.clone();
        let st = Arc::clone(&state);
        match tauri::async_runtime::spawn_blocking(move || scan_status(&app, &st, &cfg, false))
            .await
        {
            Ok(Ok(r)) => log::info!(
                "SVN 预热完成：{} 个条目{}",
                r.scanned,
                if r.has_conflict { "，有冲突" } else { "" }
            ),
            // 非工作副本、没有桥、凭据失效都走这里：用户没打开版本页，静默即可
            Ok(Err(e)) => log::info!("SVN 预热跳过：{e}"),
            Err(e) => log::warn!("SVN 预热任务失败：{e}"),
        }
    });
}

/// 把桥返回的条目按模块归位。
///
/// 归位用的是 `svn_status_cache::module_of`——和 watcher 标脏用的是同一个函数。
/// 两边对不上会出现「标脏了 A、结果写进 B」，下一次又把 A 当脏的重扫一遍，
/// 而 B 的旧条目永远不更新。
fn by_module(root: &Path, got: &BridgeStatus) -> BTreeMap<String, Vec<RawEntry>> {
    let mut out: BTreeMap<String, Vec<RawEntry>> = BTreeMap::new();
    // 先按桥报的模块建空桶：这一轮扫过但没有任何改动的模块也要有一条空记录，
    // 增量合并时才会把它的旧条目覆盖掉（否则已撤销的改动会一直挂在列表上）
    for name in &got.modules {
        out.insert(name.clone(), Vec::new());
    }
    for e in &got.entries {
        let key = svn_status_cache::module_of(root, Path::new(&e.path)).unwrap_or_default();
        out.entry(key).or_default().push(e.clone());
    }
    out
}

/// 调桥扫一次。`only` 为 None = 全量。
///
/// 流式上屏：桥每扫完一个模块，会在同一条 `progress` 事件里带上该模块的原始条目
/// （见 `NcSvnBridge.status` 的注释）。这里把它们转成界面条目，随扫描纪元立刻
/// 推给前端——用户先看到已扫完的模块，剩下的继续扫。**这只是上屏时机**：
/// 最终结论仍然来自下面那份完整结果（顺序、去重、缓存合并都不受它影响）。
///
/// 多工程：两条事件都带 `root`（本次扫的是哪个工程）。前端流式合并按
/// 「根 + 模块」定位组——两个工程可能有同名录目，只按模块会并错组。
fn fetch_status(
    app: &AppHandle,
    bridge: &Bridge,
    root: &Path,
    epoch: u64,
    only: Option<&BTreeSet<String>>,
) -> Result<BridgeStatus, String> {
    let root_s = crate::nc_home::strip_verbatim(root).display().to_string();
    let emitter = app.clone();
    // 闭包要整份带走 root 字符串（move 语义），args 又要借 root_s——
    // 提前克隆一份给闭包，否则 E0505（borrow 与 move 冲突）
    let root_emit = root_s.clone();
    let mut args: Vec<&str> = vec![&root_s];
    let joined = only.map(|set| set.iter().cloned().collect::<Vec<_>>().join("\t"));
    if let Some(j) = &joined {
        args.push(j);
    }
    let v = bridge
        .call_with_progress("status", &args, T_STATUS, move |p| {
            // 进度只是提示：发不出去（窗口已关）不影响扫描结果。
            // scanned 缺失（理论上不该发生）就不发进度，但单元条目照发——
            // 两件事互不依赖
            if let Some(n) = p.get("scanned").and_then(|x| x.as_i64()) {
                let _ = emitter.emit(
                    "svn-scan-progress",
                    serde_json::json!({
                        "scanned": n,
                        "done": p.get("done").and_then(|x| x.as_u64()),
                        "total": p.get("total").and_then(|x| x.as_u64()),
                        "module": p.get("module").and_then(|x| x.as_str()),
                        "root": &root_emit,
                    }),
                );
            }
            // 该单元的条目：没有这个字段就是老桥（或非 status 命令），跳过即可
            let items = unit_items(root, p);
            if items.is_empty() {
                return;
            }
            let _ = emitter.emit(
                "svn-scan-unit",
                serde_json::json!({
                    "epoch": epoch,
                    "root": &root_emit,
                    "module": p.get("module").and_then(|x| x.as_str()).unwrap_or(""),
                    "items": items,
                }),
            );
        })
        .map_err(|e| split_code_label(e.code, e.message))?;
    let entries: Vec<RawEntry> = serde_json::from_value(v["entries"].clone())
        .map_err(|e| format!("解析 SVN 状态失败: {e}"))?;
    let modules: Vec<String> = serde_json::from_value(v["modules"].clone()).unwrap_or_default();
    Ok(BridgeStatus {
        scanned: v["scanned"].as_i64().unwrap_or(0),
        modules,
        entries,
    })
}

/// 桥的 progress 事件里的单元条目 → 界面条目。
///
/// 纯函数：条目缺失、字段畸形、整段不是数组都返回空_vec_（流式上屏丢了只等于
/// 「这一模块等最终结果」，绝不让一次坏事件把整轮扫描带崩）。
pub(super) fn unit_items(root: &Path, progress: &serde_json::Value) -> Vec<ChangeItem> {
    let Some(entries) = progress.get("entries") else {
        return Vec::new();
    };
    let entries: Vec<RawEntry> = match serde_json::from_value(entries.clone()) {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    svn_view::items_for(root, &entries)
}

/// 命令层错误统一编码成 `code|message`：前端按第一个 `|` 切开，`code` 决定引导方式
/// （`auth` 弹登录框、`conflict` 指到冲突面板、其余原样显示）。
pub(super) fn split_code_label(code: String, message: String) -> String {
    format!("{code}|{message}")
}

/// 单个文件的 BASE ↔ 工作副本对比。
#[tauri::command]
pub async fn svn_diff(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
) -> Result<DiffResult, String> {
    let cfg = state.config.read().await.clone();
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let target = safe_file(&cfg, &path)?;
        let bridge = bridge_for(&app, &st, &cfg)?;
        let v = bridge
            .call("diff", &[&target.display().to_string()], T_NET)
            .map_err(|e| split_code_label(e.code, e.message))?;
        let base_empty = v["empty"].as_bool().unwrap_or(true);
        let base_bytes = v["base"]
            .as_str()
            .and_then(svn_cred::b64_decode)
            .unwrap_or_default();
        // 删除文件仍要展示 BASE；缺失状态由界面单独处理，不能把删除误报成读取故障。
        if !target.exists() {
            return Ok(DiffResult {
                base_text: workspace::decode_lossy(&base_bytes).replace("\r\n", "\n"),
                working_text: String::new(),
                encoding: workspace::detect_encoding(&base_bytes).label().to_string(),
                eol: "LF".to_string(),
                base_empty,
                base_size: base_bytes.len() as u64,
                working_size: 0,
                editable: false,
            });
        }
        let working = workspace::read_text_file(&target)?;
        // BASE 用工作副本的编码解：两侧必须同一种解码，否则 GBK 文件会满屏假差异
        let base_text = if base_empty {
            String::new()
        } else {
            decode_as(&base_bytes, working.encoding)
        };
        Ok(DiffResult {
            base_text,
            working_text: working.text.clone(),
            encoding: working.encoding.label().to_string(),
            eol: match working.eol {
                workspace::Eol::Lf => "LF",
                workspace::Eol::Crlf => "CRLF",
                workspace::Eol::Mixed => "MIXED",
            }
            .to_string(),
            base_empty,
            base_size: v["size"].as_u64().unwrap_or(0),
            working_size: working.size,
            editable: working.lossless && working.eol != workspace::Eol::Mixed,
        })
    })
    .await
    .map_err(|e| format!("取差异失败: {e}"))?
}

fn decode_as(bytes: &[u8], enc: workspace::TextEncoding) -> String {
    match enc {
        workspace::TextEncoding::Utf8 => {
            let s = String::from_utf8_lossy(bytes);
            s.trim_start_matches('\u{feff}').replace("\r\n", "\n")
        }
        workspace::TextEncoding::Gbk => {
            let (cow, _, _) = encoding_rs::GBK.decode(bytes);
            cow.replace("\r\n", "\n")
        }
        workspace::TextEncoding::Utf16Le | workspace::TextEncoding::Utf16Be => {
            let decoder = if enc == workspace::TextEncoding::Utf16Le {
                encoding_rs::UTF_16LE
            } else {
                encoding_rs::UTF_16BE
            };
            decoder
                .decode_with_bom_removal(bytes)
                .0
                .replace("\r\n", "\n")
        }
    }
}

/// 提交勾选的文件。冲突文件会被桥拒绝（返回 code=conflict）。
#[tauri::command]
pub async fn svn_commit(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    paths: Vec<String>,
    message: String,
    expected_root: Option<String>,
) -> Result<CommitResult, String> {
    if paths.is_empty() {
        return Err("没有勾选任何文件".to_string());
    }
    if message.trim().is_empty() {
        return Err("提交说明不能为空".to_string());
    }
    let cfg = state.config.read().await.clone();
    validate_expected_root(&cfg, &expected_root)?;
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let bridge = bridge_for(&app, &st, &cfg)?;
        // 先解析全部路径再决定按哪个根取凭据：SVN 不能跨工作副本提交，
        // 一批勾选必须同根——不同仓库的 host 可能不同，auth 也要按那个根来。
        let mut targets = Vec::with_capacity(paths.len());
        let mut commit_root: Option<PathBuf> = None;
        for p in &paths {
            let (root, target) = safe_path(&cfg, p)?;
            match &commit_root {
                Some(prev) if *prev != root => {
                    return Err(
                        "一次提交只能包含同一个工作副本的文件，请按工程分批提交".to_string()
                    );
                }
                Some(_) => {}
                None => commit_root = Some(root),
            }
            targets.push(display_path(&target));
        }
        let root = commit_root.ok_or_else(|| "没有勾选任何文件".to_string())?;
        // 前端捕获的发起根与解析出来的根不一致（IPC 排队期间导入清单变了）：
        // 不能把 A 工程勾的文件提交到 B 工程的 wc 上，拒。
        if let Some(want) = &expected_root {
            if norm_root(&display_path(&root)) != norm_root(want) {
                return Err("勾选的文件已不属于发起时的工作副本，请重新检查后再提交".to_string());
            }
        }
        let info = wc_info(&bridge, &root)?;
        ensure_auth(&bridge, &cfg, &info.host)?;
        // 提交说明走临时文件：说明里必然有换行，塞进行协议要额外转义，不如落盘
        let msg_file = st.config_dir.join(format!("svn-commit-{}.txt", now_ms()));
        std::fs::write(&msg_file, message.trim()).map_err(|e| format!("写提交说明失败: {e}"))?;
        let mut args: Vec<String> = vec![msg_file.display().to_string()];
        args.extend(targets);
        let refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
        let result = bridge.call("commit", &refs, T_WRITE);
        let _ = std::fs::remove_file(&msg_file);
        let v = result.map_err(|e| split_code_label(e.code, e.message))?;
        Ok(CommitResult {
            revision: v["revision"].as_i64().unwrap_or(-1),
            author: v["author"].as_str().unwrap_or("").to_string(),
            added: v["added"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(|x| x.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default(),
        })
    })
    .await
    .map_err(|e| format!("提交失败: {e}"))?
}

/// Inspect incoming paths without changing the working copy.
#[tauri::command]
pub async fn svn_remote_status(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    expected_root: String,
) -> Result<RemoteStatus, AppError> {
    let cfg = state.config.read().await.clone();
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let root =
            target_root(&cfg, &Some(expected_root)).map_err(|e| AppError::input("svn.wc", e))?;
        let bridge = bridge_for(&app, &st, &cfg).map_err(|e| AppError::env("svn.bridge", e))?;
        let info = wc_info(&bridge, &root).map_err(|e| AppError::input("svn.wc", e))?;
        let request_error = |detail: String| {
            if let Some(message) = detail.strip_prefix("auth|") {
                AppError::input("svn.auth", message)
            } else if let Some(message) = detail.strip_prefix("timeout|") {
                AppError::unavailable("svn.timeout", message)
            } else {
                AppError::unavailable("svn.remote", detail)
            }
        };
        ensure_auth(&bridge, &cfg, &info.host).map_err(request_error)?;
        let value = bridge
            .call("remote_status", &[&display_path(&root)], T_STATUS)
            .map_err(|e| request_error(split_code_label(e.code, e.message)))?;
        let result: RemoteStatus = serde_json::from_value(value)
            .map_err(|e| AppError::data("svn.remoteStatus", format!("远端清单无效: {e}")))?;
        if result.revision < 0 {
            return Err(AppError::data(
                "svn.remoteRevision",
                "未能核实远端版本，请重新检查",
            ));
        }
        Ok(result)
    })
    .await
    .map_err(|e| AppError::internal("svn.remoteTask", format!("检查远端失败: {e}")))?
}

/// 单独返回更新结果；前端复扫失败也不会把已经完成的更新显示成失败。
#[tauri::command]
pub async fn svn_update(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    expected_root: Option<String>,
    revision: Option<i64>,
) -> Result<UpdateResult, String> {
    if revision.is_some_and(|value| value < 1) {
        return Err("要更新到的版本号必须大于零".to_string());
    }
    let cfg = state.config.read().await.clone();
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        // 目标工程是显式入参：没传 = 主工程（旧行为），传了就必须还在导入清单里
        let root = target_root(&cfg, &expected_root)?;
        let bridge = bridge_for(&app, &st, &cfg)?;
        let info = wc_info(&bridge, &root)?;
        ensure_auth(&bridge, &cfg, &info.host)?;
        let root_path = display_path(&root);
        if revision.is_some_and(|target| info.revision > target) {
            return Err("工作副本已处于更高版本，请重新检查远端改动".to_string());
        }
        let revision_arg = revision.map(|value| value.to_string());
        let mut args = vec![root_path.as_str()];
        args.extend(revision_arg.as_deref());
        let v = bridge
            .call("update", &args, T_WRITE)
            .map_err(|e| split_code_label(e.code, e.message))?;
        Ok(UpdateResult {
            revision: v["revision"]
                .as_i64()
                .filter(|value| *value >= 0)
                .ok_or("服务器未返回更新版本，请重新核对工作副本")?,
            added: v["added"].as_u64(),
            deleted: v["deleted"].as_u64(),
            modified: v["modified"].as_u64(),
            skipped: v["skipped"].as_u64(),
        })
    })
    .await
    .map_err(|e| format!("更新失败: {e}"))?
}

/// 撤销本地改动。**先备份再 revert**。
#[tauri::command]
pub async fn svn_revert(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    paths: Vec<String>,
    recursive: bool,
    expected_root: Option<String>,
) -> Result<RevertResult, String> {
    if paths.is_empty() {
        return Err("没有选中要撤销的文件".to_string());
    }
    let cfg = state.config.read().await.clone();
    validate_expected_root(&cfg, &expected_root)?;
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let bridge = bridge_for(&app, &st, &cfg)?;
        // 逐路径解析归属根：一批撤销可能横跨多个工作副本（界面按工程展示，
        // 勾选却是用户跨着做的），备份必须落在**各自的**根旁边。
        // 同一根的目标共用一个备份目录——同级工程共父目录时天然还是一个目录。
        let mut targets: Vec<(PathBuf, PathBuf)> = Vec::with_capacity(paths.len());
        for p in &paths {
            targets.push(safe_path(&cfg, p)?);
        }
        // 备份：<工作副本上一级>/.ncforge-revert-<ts>/<相对路径>（见 backup_root）
        let ts = now_ms();
        let mut backups: BTreeMap<PathBuf, PathBuf> = BTreeMap::new();
        for (root, target) in &targets {
            if !target.is_file() {
                continue;
            }
            let dir = backups
                .entry(root.clone())
                .or_insert_with(|| backup_root(root, &st.config_dir, "revert", ts));
            let rel = target.strip_prefix(root).unwrap_or(target);
            let dest = dir.join(rel);
            if let Some(parent) = dest.parent() {
                std::fs::create_dir_all(parent).map_err(|e| format!("建备份目录失败: {e}"))?;
            }
            std::fs::copy(target, &dest)
                .map_err(|e| format!("备份 {:?} 失败: {e}", target.display()))?;
        }
        let mut args: Vec<String> = vec![if recursive { "1".into() } else { "0".into() }];
        args.extend(targets.iter().map(|(_, t)| t.display().to_string()));
        let refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
        let v = bridge
            .call("revert", &refs, T_WRITE)
            .map_err(|e| split_code_label(e.code, e.message))?;
        Ok(RevertResult {
            count: v["count"].as_u64().unwrap_or(0) as usize,
            backup_dirs: backups
                .into_values()
                .map(|d| d.display().to_string())
                .collect(),
        })
    })
    .await
    .map_err(|e| format!("撤销失败: {e}"))?
}

/// 冲突二选一：`mine` / `theirs` / `base`。
///
/// **先备份再落盘**，与撤销同一套标准：`doResolve` 会顺手删掉 `.mine` / `.rN`
/// 三个临时文件，删了就再没有「另一版」可看，而选错版本在冲突处理里太常见了。
/// 以前这里一点即落盘、连确认都没有，是全仓唯一没有回头路的写操作。
#[tauri::command]
pub async fn svn_resolve(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
    choice: String,
    expected_root: Option<String>,
) -> Result<ResolveResult, String> {
    if !matches!(choice.as_str(), "mine" | "theirs" | "base") {
        return Err("未知的解决方式".to_string());
    }
    let cfg = state.config.read().await.clone();
    validate_expected_root(&cfg, &expected_root)?;
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        // 归属根跟着文件走：备份目录按**目标自己的**工作副本定位
        let (root, target) = safe_path(&cfg, &path)?;
        let bridge = bridge_for(&app, &st, &cfg)?;
        let backup_dir = backup_conflict_files(&root, &target, &st.config_dir, &path)?;
        bridge
            .call("resolve", &[&choice, &display_path(&target)], T_NET)
            .map_err(|e| split_code_label(e.code, e.message))?;
        Ok(ResolveResult {
            backup_dir: backup_dir.map(|d| d.display().to_string()),
        })
    })
    .await
    .map_err(|e| format!("解决冲突失败: {e}"))?
}

/// 把 `<文件>.mine` / `<文件>.r<数字>` 拷到备份目录，返回（有东西可拷时的）目录。
///
/// 版本号事先不知道（服务器把冲突版本写成 `.r1234`，本地那一版是 `.mine`），
/// 所以按文件名前缀扫一遍目录，而不是拼死一个名字。
pub(super) fn backup_conflict_files(
    root: &Path,
    target: &Path,
    config_dir: &Path,
    requested: &str,
) -> Result<Option<PathBuf>, String> {
    let (Some(parent), Some(name)) = (target.parent(), target.file_name().and_then(|n| n.to_str()))
    else {
        return Ok(None);
    };
    let prefix = format!("{name}.");
    let mut found = Vec::new();
    if let Ok(entries) = std::fs::read_dir(parent) {
        for entry in entries.flatten() {
            let Some(fname) = entry.file_name().to_str().map(str::to_string) else {
                continue;
            };
            let Some(suffix) = fname.strip_prefix(&prefix) else {
                continue;
            };
            let is_conflict = suffix == "mine"
                || (suffix.starts_with('r') && suffix[1..].chars().all(|c| c.is_ascii_digit()));
            if is_conflict && entry.path().is_file() {
                found.push(entry.path());
            }
        }
    }
    if target.is_file() {
        found.push(target.to_path_buf());
    }
    if found.is_empty() {
        return Ok(None);
    }
    let dir = backup_root(root, config_dir, "resolve", now_ms());
    let rel_dir = target
        .parent()
        .and_then(|p| p.strip_prefix(root).ok())
        .unwrap_or(Path::new(""));
    let dest_dir = dir.join(rel_dir);
    std::fs::create_dir_all(&dest_dir).map_err(|e| format!("建备份目录失败: {e}"))?;
    for src in found {
        let Some(n) = src.file_name() else { continue };
        let dest = dest_dir.join(n);
        std::fs::copy(&src, &dest)
            .map_err(|e| format!("备份 {} 失败: {e}（{requested}）", src.display()))?;
    }
    Ok(Some(dest_dir))
}

/// 标记/取消「已审」。`reviewed = false` 时删掉标记。
#[tauri::command]
pub async fn svn_review_mark(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
    revision: i64,
    reviewed: bool,
) -> Result<(), String> {
    let cfg = state.config.read().await.clone();
    let st = state.inner().clone();
    let cfg_dir = st.config_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // 这个 key 会落盘、下次 status 时被读回来，所以路径必须过白名单：
        // 不能让前端把工作区外的任意路径写进标记文件。
        let target = safe_file(&cfg, &path)?;
        // P0-4：代码面标记时前端没有 status 数据，传 -1（版本未知）。后端自己
        // 查单文件 BASE 版本，不让 0 冒充版本号去和真 revision 比（0 != 14231
        // 会让「恰好有改动、最需要标记」的文件过几秒就失效）。查不到就保持 -1，
        // `mark_ok` 会跳过版本维度、仅按 mtime/size 判失效。
        let revision = if !reviewed || revision > 0 {
            revision
        } else {
            let target_s = target.display().to_string();
            bridge_for(&app, &st, &cfg)
                .ok()
                .and_then(|b| b.call("info", &[&target_s], T_NET).ok())
                .and_then(|v| v["revision"].as_i64())
                .unwrap_or(-1)
        };
        let mut store = ReviewStore::load(&cfg_dir);
        let key = svn_review::key_of(&target);
        if reviewed {
            let md = std::fs::metadata(&target).map_err(|e| format!("读文件信息失败: {e}"))?;
            store.marks.insert(
                key,
                ReviewMark {
                    revision,
                    // 原样路径另存一份：key 是小写化的，拿去 stat 在大小写敏感的
                    // 系统上永远失败（见 `ReviewMark::path`）
                    path: target.display().to_string(),
                    mtime_ms: mtime_ms(&target).unwrap_or(0),
                    size: md.len(),
                    at_ms: now_ms(),
                },
            );
        } else {
            store.marks.remove(&key);
        }
        store.save(&cfg_dir)
    })
    .await
    .map_err(|e| format!("保存审查标记失败: {e}"))?
}

/// 清掉所有失效标记（文件被改过/不在了），返回剩余条数。
#[tauri::command]
pub async fn svn_review_prune(state: tauri::State<'_, Arc<AppState>>) -> Result<usize, String> {
    let st = state.inner().clone();
    let cfg_dir = st.config_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut store = ReviewStore::load(&cfg_dir);
        let left = store.retain_valid(|key, mark| {
            let p = mark.fs_path(key);
            let mt = mtime_ms(p)?;
            let md = std::fs::metadata(p).ok()?;
            Some((mt, md.len()))
        });
        store.save(&cfg_dir)?;
        Ok(left)
    })
    .await
    .map_err(|e| format!("清理审查标记失败: {e}"))?
}

/// 备份目录的候选基线目录（多根，v2）。
///
/// 与 `backup_root` 同口径：正常是工作副本的上一级；工作副本根是盘符根时那里没有
/// 父目录，备份会落到配置目录。多工程下**每个**已导入工程的上一级都可能是备份
/// 落点（revert / resolve 按目标自己的根备份），所以每个根的父目录都要扫——
/// 否则链接工程的备份在维护面板里永远看不到，而它们同样不会自己消失。
/// 按目录去重（同级工程共父目录时天然合并），保持工程顺序。
fn backup_bases(cfg: &AppConfig, config_dir: &Path) -> Result<Vec<PathBuf>, String> {
    let mut bases: Vec<PathBuf> = Vec::new();
    for root in roots_of(cfg)? {
        if let Some(parent) = crate::nc_home::strip_verbatim(&root).parent() {
            if !parent.as_os_str().is_empty() && !bases.iter().any(|b| b == parent) {
                bases.push(parent.to_path_buf());
            }
        }
    }
    if !bases.iter().any(|b| b == config_dir) {
        bases.push(config_dir.to_path_buf());
    }
    Ok(bases)
}

/// 维护面板的数据：备份目录盘点 + 审查标记统计。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HousekeepingInfo {
    /// 备份目录所在的目录（各工程工作副本的上一级，按工程顺序）。界面上告诉用户去哪儿找。
    pub base_dirs: Vec<String>,
    pub backups: Vec<svn_backup::BackupDir>,
    pub total_bytes: u64,
    /// 审查标记总数 / 仍然有效 / 已失效。
    ///
    /// 这里的「有效」只按**文件本身**判（还在、mtime 与长度没变）：版本号有没有变要
    /// 扫一遍工作副本才知道（7.6 秒），而维护面板不该为了三个数字付这个代价。
    /// 所以 revision 维度失效的标记会算在「有效」里，但它在改动列表里已经不生效了。
    pub review_total: usize,
    pub review_valid: usize,
    pub review_stale: usize,
}

/// 维护面板：列出备份目录与审查标记统计。只读，不碰磁盘内容。
#[tauri::command]
pub async fn svn_housekeeping(
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<HousekeepingInfo, String> {
    let cfg = state.config.read().await.clone();
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let bases = backup_bases(&cfg, &st.config_dir)?;
        let backups = svn_backup::scan_all(&bases);
        let total_bytes = backups.iter().map(|b| b.bytes).sum();
        let store = ReviewStore::load(&st.config_dir);
        let review_total = store.marks.len();
        let mut review_valid = 0;
        for (key, mark) in &store.marks {
            let p = mark.fs_path(key);
            let (Some(mt), Ok(md)) = (mtime_ms(p), std::fs::metadata(p)) else {
                continue;
            };
            if mark.mtime_ms == mt && mark.size == md.len() {
                review_valid += 1;
            }
        }
        Ok(HousekeepingInfo {
            base_dirs: bases.iter().map(|b| b.display().to_string()).collect(),
            backups,
            total_bytes,
            review_total,
            review_valid,
            review_stale: review_total.saturating_sub(review_valid),
        })
    })
    .await
    .map_err(|e| format!("盘点备份目录失败: {e}"))?
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupPurgeResult {
    pub deleted: usize,
    pub bytes: u64,
    /// 逐个删时失败的条目。一次失败不该把前面已删的数字吞掉——不可回滚，
    /// 用户需要知道「删了几个、释放多少、哪几个没删掉」。
    pub failed: Vec<PurgeFailure>,
}

#[derive(Debug, Serialize)]
pub struct PurgeFailure {
    pub name: String,
    pub message: String,
}

/// 删除指定的备份目录（按**目录名**，不按路径）。
///
/// 名字与父目录的校验在 `svn_backup::confirm_target` 里，这里只负责取基线目录。
/// 单个失败不中断整批：继续删剩下的，失败的条目连原因一起回给前端。
#[tauri::command]
pub async fn svn_backup_delete(
    state: tauri::State<'_, Arc<AppState>>,
    names: Vec<String>,
) -> Result<BackupPurgeResult, String> {
    if names.is_empty() {
        return Err("没有选中要删除的备份".to_string());
    }
    let cfg = state.config.read().await.clone();
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let bases = backup_bases(&cfg, &st.config_dir)?;
        let mut out = BackupPurgeResult {
            deleted: 0,
            bytes: 0,
            failed: Vec::new(),
        };
        for name in &names {
            match svn_backup::delete(&bases, name) {
                Ok(n) => {
                    out.bytes += n;
                    out.deleted += 1;
                }
                Err(e) => out.failed.push(PurgeFailure {
                    name: name.clone(),
                    message: e,
                }),
            }
        }
        Ok(out)
    })
    .await
    .map_err(|e| format!("删除备份失败: {e}"))?
}

/// 保存用户输入的账号密码（密码 DPAPI 加密后落盘）。
///
/// **先联网验证再落盘**：以前这里只写配置、什么都不校验，界面写「验证中…」而实际
/// 错误密码也回「账号已保存」——错误要等下一次 commit/update 才爆，用户还记得
/// 「刚才明明验证过了」。校验用一次 `log`（limit=1）：它是真正走服务器鉴权的轻量调用。
/// 验证失败时连桥也不能留（里面已经装上了这份错凭据），重启它再报错。
#[tauri::command]
pub async fn svn_auth_set(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    user: String,
    password: String,
) -> Result<(), String> {
    if user.trim().is_empty() || password.is_empty() {
        return Err("账号和密码都不能为空".to_string());
    }
    let user = user.trim().to_string();
    let cfg = state.config.read().await.clone();
    let st = state.inner().clone();
    let (bridge, root) = {
        let home_cfg = cfg.clone();
        let st2 = st.clone();
        let app2 = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let root = root_of(&home_cfg)?;
            let bridge = bridge_for(&app2, &st2, &home_cfg)?;
            Ok::<_, String>((bridge, root))
        })
        .await
        .map_err(|e| format!("取 SVN 桥失败: {e}"))??
    };

    let probe = {
        let user = user.clone();
        // 密码要留在外面落盘（DPAPI），闭包里只能用一份副本
        let pass = password.clone();
        let root = root.display().to_string();
        let bridge = bridge.clone();
        tauri::async_runtime::spawn_blocking(move || {
            bridge
                .call("auth", &[&user, &pass], T_NET)
                .map_err(|e| split_code_label(e.code, e.message))?;
            // limit=1：只要「服务器认这个账号」这一条信息，不关心历史内容
            bridge
                .call("log", &[&root, "1", "0"], T_NET)
                .map_err(|e| split_code_label(e.code, e.message))
        })
        .await
        .map_err(|e| format!("验证账号失败: {e}"))?
    };
    if let Err(e) = probe {
        // 桥里现在是这份错凭据，留着会让后续所有调用都以为已登录
        bridge.restart();
        return Err(if parse_code(&e) == "auth" {
            "auth|密码不正确（或这个账号没有该仓库的读权限），没有保存".to_string()
        } else {
            e
        });
    }

    // 账号已经验证通过，存不下口令只失去「记住」，不该让这次登录失败
    let encoded = match svn_cred::secret::seal(&password) {
        Ok(e) => Some(e),
        Err(e) => {
            log::warn!("SVN 口令没能存到本机，下次要重新输入：{e}");
            None
        }
    };
    state
        .update_config(|c| {
            if let Some(prev) = c.svn_password_dpapi.take() {
                svn_cred::secret::forget(&prev);
            }
            c.svn_user = Some(user.clone());
            c.svn_password_dpapi = encoded.clone();
            Ok(())
        })
        .await?;
    Ok(())
}

/// 从 `code|message` 里取 code（与 `split_code_label` 对称）。
fn parse_code(e: &str) -> &str {
    match e.find('|') {
        Some(i) => &e[..i],
        None => "",
    }
}

#[cfg(test)]
mod upgrade_tests {
    use super::*;
    #[test]
    fn queued_write_cannot_target_another_workspace() {
        let cfg = AppConfig {
            workspace_root: Some("D:/Source/".to_string()),
            ..AppConfig::default()
        };
        // 没传 expected = 主工程（旧行为 / 首帧）：放行
        assert!(validate_expected_root(&cfg, &None).is_ok());
        // expected 是主工程（大小写 / 分隔符不敏感）：放行
        assert!(validate_expected_root(&cfg, &Some("d:\\source".to_string())).is_ok());
        // 不在清单里：拒——IPC 排队期间被移出导入清单的根不能当写目标
        assert!(validate_expected_root(&cfg, &Some("D:/Other".to_string())).is_err());
    }

    /// 在临时目录下建「主工程 + 两个导入成员」，返回 (cfg, 临时目录)。
    fn cfg_with_members(tag: &str, extra: &[&str]) -> (AppConfig, PathBuf) {
        let base = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/test-tmp");
        let temp = base.join(format!("ncf-svn-roots-{tag}-{}", now_ms()));
        let primary = temp.join("main");
        std::fs::create_dir_all(&primary).unwrap();
        let mut members = Vec::new();
        for name in extra {
            let dir = temp.join(name);
            std::fs::create_dir_all(&dir).unwrap();
            members.push(crate::config::ProjectMemberConfig {
                name: (*name).to_string(),
                path: dir.display().to_string(),
            });
        }
        let cfg = AppConfig {
            workspace_root: Some(primary.display().to_string()),
            project_members: Some(members),
            ..AppConfig::default()
        };
        (cfg, temp)
    }

    #[test]
    fn imported_member_root_is_a_valid_target() {
        let (cfg, temp) = cfg_with_members("member", &["linked"]);
        // 主工程（没传 expected 时的默认值）
        assert!(target_root(&cfg, &None).is_ok());
        // 导入的成员：合法目标（v2 没有「当前工程」身份）
        assert!(target_root(&cfg, &Some(temp.join("linked").display().to_string())).is_ok());
        // 目录在盘上但没导入：拒
        let outsider = temp.join("outsider");
        std::fs::create_dir_all(&outsider).unwrap();
        assert!(target_root(&cfg, &Some(outsider.display().to_string())).is_err());
        std::fs::remove_dir_all(&temp).unwrap();
    }

    #[test]
    fn safe_path_attributes_to_the_longest_matching_root() {
        // 嵌套工程：main/pminv 既是 main 的子目录、又是一个独立工程。
        // 按短根归位会把文件算到另一个工程的 wc 上——提交串库、备份落错位置。
        let (cfg, temp) = cfg_with_members("nested", &[]);
        let main = temp.join("main");
        let nested = main.join("pminv");
        std::fs::create_dir_all(nested.join("pu")).unwrap();
        let nested_file = nested.join("pu").join("A.java");
        std::fs::write(&nested_file, "class A {}").unwrap();
        // 手动把嵌套目录加进成员清单（cfg_with_members 只建了平级成员）
        let mut cfg = cfg;
        cfg.project_members = Some(vec![crate::config::ProjectMemberConfig {
            name: "pminv".to_string(),
            path: nested.display().to_string(),
        }]);
        let (root, target) = safe_path(&cfg, &nested_file.display().to_string()).unwrap();
        assert_eq!(root, nested, "嵌套工程里的文件必须归到最长匹配的根");
        assert_eq!(target, nested_file);
        // 主工程自己的文件仍然归主工程
        let own = main.join("B.java");
        std::fs::write(&own, "class B {}").unwrap();
        let (root2, _) = safe_path(&cfg, &own.display().to_string()).unwrap();
        assert_eq!(root2, main);
        // 两个工程之外的路径：拒
        assert!(safe_path(&cfg, &temp.join("x").display().to_string()).is_err());
        std::fs::remove_dir_all(&temp).unwrap();
    }

    #[test]
    fn conflict_backup_preserves_working_and_all_versions() {
        let base = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/test-tmp");
        let temp = base.join(format!("ncf-svn-backup-{}", now_ms()));
        let root = temp.join("wc");
        std::fs::create_dir_all(&root).unwrap();
        let target = root.join("A.java");
        for name in ["A.java", "A.java.mine", "A.java.r2", "A.java.r9"] {
            std::fs::write(root.join(name), name).unwrap();
        }
        let backup = backup_conflict_files(&root, &target, &temp.join("config"), "A.java")
            .unwrap()
            .unwrap();
        for name in ["A.java", "A.java.mine", "A.java.r2", "A.java.r9"] {
            assert_eq!(std::fs::read_to_string(backup.join(name)).unwrap(), name);
        }
        assert!(temp.starts_with(&base));
        std::fs::remove_dir_all(temp).unwrap();
    }
}

#[cfg(test)]
mod stream_tests {
    use super::*;

    fn root() -> PathBuf {
        PathBuf::from("C:").join("ws")
    }

    #[test]
    fn 单元条目转成界面条目() {
        let root = root();
        let progress = serde_json::json!({
            "scanned": 12,
            "done": 3,
            "total": 66,
            "module": "pu",
            "entries": [
                {"path": root.join("pu").join("A.java").to_string_lossy(), "status": "modified", "revision": 7, "dir": false},
                {"path": root.join("pu").join("B.java").to_string_lossy(), "status": "unversioned", "revision": -1, "dir": false},
            ],
        });
        let items = unit_items(&root, &progress);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].rel, "pu/A.java");
        assert_eq!(items[0].letter, "M");
        assert_eq!(items[0].revision, 7);
        assert_eq!(items[1].letter, "?");
        assert_eq!(items[1].revision, -1);
    }

    #[test]
    fn 没有条目或条目畸形时流式静默跳过() {
        let root = root();
        // 老桥的 progress 没有 entries：不等最终结果也不该崩
        assert!(unit_items(&root, &serde_json::json!({"scanned": 1})).is_empty());
        // 条目缺字段 / 类型不对：同样返回空，让这一模块等最终结果
        assert!(unit_items(&root, &serde_json::json!({"entries": "不是数组"})).is_empty());
        assert!(unit_items(&root, &serde_json::json!({"entries": [{"path": 1}]})).is_empty());
    }

    #[test]
    fn 扫描纪元单调递增() {
        let a = next_scan_epoch();
        let b = next_scan_epoch();
        assert!(b > a, "纪元必须单调递增，否则前端分不清新旧扫描");
    }
}
