//! 代码智能命令：启停 jdt.ls，并把前端的 LSP 请求/通知透传过去。
//!
//! 这里不做 LSP 与 Monaco 的语义转换（前端做），只管三件事：
//! 1. 拉起：影子工程生成 → 启动 jdt.ls → 握手；
//! 2. 路径：真实文件路径与影子工程 URI 互转（见 `lang.rs`），前端永远只看到真实路径；
//! 3. 事件：`lang-status`（状态）、`lang-notify`（诊断等通知，URI 已换回真实路径）。

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{Emitter, Manager};

use super::compile_cmds::{cached_index, resolve_in_roots, workspace_roots, ProjectRoots};
use crate::config::{AppConfig, ShadowMode};
use crate::lang::{
    instance_for_path, validate_xmx, LangInstance, LangSession, LangStatus, DEFAULT_XMX_MB,
    LANG_INSTANCE_MAX,
};
use crate::lsp::{build_initialize_params, build_settings, JdtlsLaunch, LspClient, LspHandler};
use crate::nc_home::{self, NcHome};
use crate::shadow::{self, ShadowSpec};
use crate::state::AppState;

fn lock_lang(state: &AppState) -> std::sync::MutexGuard<'_, crate::lang::LangRun> {
    state.lang.lock().unwrap_or_else(|e| e.into_inner())
}

/// 更新某个实例的状态；它是焦点时才发 `lang-status` 事件。
///
/// 多实例下前端状态栏只显示焦点（最近编辑的工程）——非焦点实例的变化等它成为
/// 焦点时由 `ensure` 全量补发，省得每个后台实例的进度都往界面上推。
///
/// 🔴 **状态更新不算「使用」，不能 `touch`**：后台实例建索引时每秒推好几条进度，
/// 一旦 touch 就把它顶成焦点，前端 `view` 跟着切到那个工程（`langReady()` 变 false），
/// 用户正在编辑的文件的补全/跳转全部失效；等后台 ready 又跳回来。焦点只由真实的
/// 用户动作改（打开文件走 `lang_start`）。
fn set_instance_status(app: &tauri::AppHandle, state: &AppState, root: &Path, status: LangStatus) {
    let focused = {
        let mut run = lock_lang(state);
        let Some(inst) = run.instance_mut(root) else {
            return; // 实例已被淘汰/停止：这条状态没人要了
        };
        inst.status = status;
        // 只刷新焦点镜像（`run.status`），不动 LRU 顺序
        run.sync_focus();
        // 🔴 用 `covers` 而不是 `root ==`：并入的兄弟工程不是实例的**身份根**，
        // 按身份根比会让「并入后」的每一次状态更新都判成「不是焦点」⇒ 不推事件，
        // 状态栏停在旧工程上（实测：并入 `aierhh` 后文案一直不变）。
        run.focus().is_some_and(|i| i.covers(root))
    };
    if focused {
        let _ = app.emit("lang-status", lock_lang(state).status.clone());
    }
}

/// jdt.ls 目录候选顺序：环境变量 `NCFORGE_JDTLS_DIR`（手动指定，最高优先）→
/// 外部资源包（按需下载安装，`config_dir/resources/jdtls@<version>`）→
/// 安装包资源目录（v0.1.0 及以前的旧安装兜底）→ 源码树资源（开发模式）。
///
/// 历史上这里还有第四个候选 `config_dir/jdtls`（给手工放置的用户留的门）。
/// 资源包外置后统一为 `config_dir/resources/` 一套约定——两个 config 目录布局
/// 并存只会漂移，手工放置的用户改走环境变量（错误信息里指明了）。
/// 一个 jdt.ls 目录是否**真的能跑起来**。
///
/// 只看 `plugins/` 存在不够：复制中断、`cargo clean` 后重跑 `jdtls:fetch` 只做了一半，
/// 都会留下「有 plugins 目录但缺 bundle」的半残目录。这种目录被选中后 equinox 会在
/// 启动早期崩掉（实测留下 `UnknownHostException: configuration` +
/// `EclipseStarter.searchForBundle` 的 NPE），而状态栏只会说「代码智能不可用」。
/// 所以这里按启动必需项逐个查，缺哪个就说哪个。
fn usable_jdtls(dir: &Path) -> Result<(), String> {
    let plugins = dir.join("plugins");
    if !plugins.is_dir() {
        return Err("没有 plugins 目录".to_string());
    }
    let config_ini = dir
        .join(if cfg!(windows) {
            "config_win"
        } else {
            "config_linux"
        })
        .join("config.ini");
    if !config_ini.is_file() {
        return Err(format!("没有 {}", config_ini.display()));
    }
    let names: Vec<String> = std::fs::read_dir(&plugins)
        .map_err(|e| format!("读不了 {}: {e}", plugins.display()))?
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    let missing = |pred: &dyn Fn(&str) -> bool, what: &str| -> Result<(), String> {
        if names.iter().any(|n| pred(n)) {
            Ok(())
        } else {
            Err(format!("缺 {what}"))
        }
    };
    missing(
        &|n| n.starts_with("org.eclipse.equinox.launcher_") && n.ends_with(".jar"),
        "equinox 启动 jar",
    )?;
    missing(
        &|n| n.starts_with("org.eclipse.jdt.ls.core_"),
        "jdt.ls 核心 bundle",
    )?;
    missing(
        &|n| n.starts_with("org.eclipse.osgi_"),
        "OSGi framework bundle",
    )?;
    Ok(())
}

/// java-debug 的 bundle 路径。
///
/// 放在 `<jdtls>/java-debug/` 而不是 `plugins/`：后者由 equinox 按 config.ini 装配，
/// 塞进去会被当成平台 bundle 参与启动解析。这个 jar 由 `fetch-jdtls.mjs` 下载并校验，
/// 旧资源包里没有时返回 `None`——语言服务不受影响，只是没有调试。
pub fn java_debug_bundle(ls_dir: &Path) -> Option<PathBuf> {
    let jar = ls_dir
        .join("java-debug")
        .join("com.microsoft.java.debug.plugin-0.32.0.jar");
    jar.is_file().then_some(jar)
}

/// 本仓库自带的 jdt.ls 扩展 bundle（目前只有 `ncforge.typeHierarchy`）。
///
/// 与 java-debug 不同，它不由 jdt.ls 资源包分发，而是随安装包走 `resources/jdtls-ext/`；
/// 因此候选顺序是「app 资源目录 → 源码目录」。找不到就返回 `None`：类型层级不可用，
/// 语言服务照常起（和调试一个原则，别让一个可选功能拖垮整条链路）。
pub fn jdtls_ext_bundle(app: &tauri::AppHandle) -> Option<PathBuf> {
    let name = "ncforge-jdt-ext.jar";
    let mut cands: Vec<PathBuf> = Vec::new();
    if let Ok(p) = std::env::var("NCFORGE_JDTLS_EXT_JAR") {
        cands.push(PathBuf::from(p));
    }
    if let Ok(dir) = app.path().resource_dir() {
        cands.push(dir.join("jdtls-ext").join(name));
    }
    cands.push(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("jdtls-ext")
            .join(name),
    );
    cands.into_iter().find(|p| p.is_file())
}

pub(crate) fn find_jdtls(app: &tauri::AppHandle, config_dir: &Path) -> Result<PathBuf, String> {
    let mut cands: Vec<PathBuf> = Vec::new();
    if let Ok(env_dir) = std::env::var("NCFORGE_JDTLS_DIR") {
        cands.push(PathBuf::from(env_dir));
    }
    if let Some(dir) =
        crate::resource_pack::active_dir(config_dir, crate::resource_pack::PACK_JDTLS)
    {
        cands.push(dir);
    }
    if let Ok(dir) = app.path().resource_dir() {
        cands.push(dir.join("jdtls"));
    }
    cands.push(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("jdtls"),
    );
    // 逐个查，把「跳过它的原因」攒起来：全都不行时，错误信息要能说清每个候选
    // 差在哪，而不是笼统一句「找不到组件」——否则用户只会去重装。
    let mut skipped: Vec<String> = Vec::new();
    for dir in cands {
        match usable_jdtls(&dir) {
            Ok(()) => return Ok(dir),
            Err(why) => skipped.push(format!("{}：{why}", dir.display())),
        }
    }
    Err(format!(
        "找不到可用的 Java 语言服务组件（jdt.ls）。请点击下载按钮，或到设置 → 维护 → 组件与更新下载；\
         或设置环境变量 NCFORGE_JDTLS_DIR 指定已有目录。已检查：{}",
        skipped.join("；")
    ))
}

/// jdt.ls 死因的现场：stderr 尾部 + configuration 目录里最新的 OSGi 日志尾部。
///
/// 只说「进程意外退出」对排查毫无帮助：真正的错误（OSGi 配置区解析失败、堆溢出、
/// 启动参数不认识）全在这两处文本里。带上它们，用户 hover 状态栏就能看到原因，
/// 也省掉一轮「远程猜」。
fn crash_hint(stderr_log: &Path, osgi_dir: &Path) -> String {
    let mut parts: Vec<String> = Vec::new();
    if let Some(t) = tail_lines(stderr_log, 6) {
        parts.push(format!("stderr：{t}"));
    }
    if let Some(p) = newest_log(osgi_dir) {
        if let Some(t) = tail_lines(&p, 8) {
            let name = p
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            parts.push(format!("{name}：{t}"));
        }
    }
    if parts.is_empty() {
        String::new()
    } else {
        format!("\n\n现场：{}", parts.join(" ｜ "))
    }
}

/// 读文件最后 `n` 行非空文本。日志可能很大，只取末尾 16KB。
fn tail_lines(path: &Path, n: usize) -> Option<String> {
    let bytes = std::fs::read(path).ok()?;
    let start = bytes.len().saturating_sub(16 * 1024);
    let text = String::from_utf8_lossy(&bytes[start..]).into_owned();
    let mut lines: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    if lines.is_empty() {
        return None;
    }
    let skip = lines.len().saturating_sub(n);
    let picked: Vec<&str> = lines.drain(skip..).collect();
    Some(picked.join(" ⏎ ").chars().take(700).collect())
}

/// configuration 目录里最新的 OSGi `.log`（equinox 只在启动出错时写它）。
fn newest_log(dir: &Path) -> Option<PathBuf> {
    std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "log"))
        .max_by_key(|p| std::fs::metadata(p).and_then(|m| m.modified()).ok())
}

/// 处理 jdt.ls 主动发来的通知：记录状态、把诊断转给前端。
struct Handler {
    app: tauri::AppHandle,
    state: Arc<AppState>,
    /// 这个实例的归属根（实例表的键）：通知与退出回调都按它找到自己那一代。
    root: PathBuf,
    module: String,
    /// 影子前缀 → 真实前缀。flat 下每个源码模块一条（single 时 1 条）。
    ///
    /// 与 `LangSession` 共享同一份 `RootMap`：运行期并进新工程时只有一处追加，
    /// 处理器立刻按新表翻译（各留一份副本的话，新工程的诊断会按旧表漏出影子路径）。
    roots: crate::lang::SharedRoots,
    /// 拉起时的代数（见 `LangInstance::generation`）。
    generation: u64,
    /// NC 自带 JDK 的根目录：`workspace/configuration` 请求要按它回 runtimes。
    runtime_home: String,
    /// 团队格式化配置（Eclipse formatter XML 的本地路径）。`workspace/configuration`
    /// 与 `didChangeConfiguration` 都要带上，否则 jdt.ls 会按默认值覆盖掉。
    formatter_xml: Option<String>,
    /// jdt.ls 的 stderr 落盘位置与 OSGi 日志目录，进程意外退出时用来带出现场。
    stderr_log: PathBuf,
    osgi_dir: PathBuf,
}

impl LspHandler for Handler {
    /// 服务端主动来问配置。
    ///
    /// `workspace/configuration` 必须真答：我们在 initialize 里声明了这个能力，jdt.ls
    /// 就会按需来拉，默认空实现回 `null` 的话，某些版本的 jdt.ls 会用**默认值覆盖**
    /// 我们用 `didChangeConfiguration` 推过去的设置（runtimes / 编译选项），
    /// 表现是「明明配了 JDK 却提示找不到 JavaSE-1.8」，而且没有任何报错。
    ///
    /// 协议要求返回与 `items` 等长的数组，每项是该 section 的配置；这里统一回整份 settings
    /// （jdt.ls 只读自己那部分，多余字段会被忽略）。
    fn on_request(&self, method: &str, params: &Value) -> Value {
        if method == "workspace/configuration" {
            let n = params["items"]
                .as_array()
                .map(|a| a.len())
                .unwrap_or(0)
                .max(1);
            let settings = build_settings(&self.runtime_home, self.formatter_xml.as_deref());
            return Value::Array(vec![settings; n]);
        }
        Value::Null
    }
    /// jdt.ls 进程没了。主动停止 / 重启时会话已先被取走（`session` 为 None）或代数已变，都不算意外。
    /// 意外退出（比如模块太大 OOM）要告诉用户，否则状态栏会一直显示「就绪」而所有请求都在默默失败。
    fn on_exit(&self, reason: &str) {
        let unexpected = {
            let mut run = lock_lang(&self.state);
            // 按 (归属根, 代数) 找自己这一代：别的实例退出、或同根的旧代收尾都不算
            let current = run
                .instance(&self.root)
                .is_some_and(|i| i.generation == self.generation && i.session.is_some());
            if current {
                if let Some(inst) = run.instance_mut(&self.root) {
                    inst.session = None;
                }
            }
            current
        };
        if unexpected {
            let hint = crash_hint(&self.stderr_log, &self.osgi_dir);
            set_instance_status(
                &self.app,
                &self.state,
                &self.root,
                LangStatus {
                    state: "error".into(),
                    root: Some(self.root.to_string_lossy().into_owned()),
                    module: Some(self.module.clone()),
                    message: format!(
                        "代码智能进程意外退出（{reason}），可能是内存上限太小，点「重试」或在设置里调大{hint}"
                    ),
                    ..LangStatus::stopped()
                },
            );
        }
    }

    fn on_notification(&self, method: &str, params: Value) {
        match method {
            "language/status" => {
                let kind = params["type"].as_str().unwrap_or_default();
                let message = params["message"].as_str().unwrap_or_default().to_string();
                // 只改自己这一代的状态：旧会话收尾时的通知不能覆盖新会话。
                // 🔴 按 (归属根, 代数) 判、不按模块名判：flat 形态下切模块只换「当前页」标签，
                // 进程不重启，用模块名比会让首次导入剩下的通知全被丢掉，
                // 状态栏就永远停在「正在建立索引」。多实例（v2 B8）下还要防别个工程的
                // 实例的通知改到这边。
                let mut cur = {
                    let run = lock_lang(&self.state);
                    let Some(inst) = run.instance(&self.root) else {
                        return;
                    };
                    if inst.generation != self.generation {
                        return;
                    }
                    inst.status.clone()
                };
                if !matches!(cur.state.as_str(), "starting" | "indexing" | "ready") {
                    return;
                }
                if kind == "ServiceReady" {
                    cur.state = "ready".into();
                    // 就绪之后不再有进度：留着 100% 会让状态栏一直挂个百分比
                    cur.progress = None;
                    cur.stage = String::new();
                    // resolver 唯一的使命就是窗口期（设计 §4 生命周期）：jdt.ls 就绪即
                    // 主动退场，不依赖前端通知、不等空闲 TTL。之后的跳转本来就比它全。
                    crate::bind_resolver::shutdown();
                } else {
                    // 原文带 NN% / A/B 时给出百分比，带不到就保持 None（不编）
                    if let Some(p) = crate::lang::parse_progress(&message) {
                        cur.progress = Some(p);
                    }
                    let stage = crate::lang::stage_of(&message, kind);
                    if !stage.is_empty() {
                        cur.stage = stage;
                    }
                }
                if !message.is_empty() {
                    cur.message = message;
                }
                set_instance_status(&self.app, &self.state, &self.root, cur);
            }
            "textDocument/publishDiagnostics" => {
                // 服务端 → 客户端方向：影子前缀换回真实前缀（最长匹配，见 `swap_prefix_multi`）。
                let mapped = crate::lang::swap_prefix_multi(
                    &params,
                    crate::lang::read_roots(&self.roots).pairs(),
                    false,
                );
                let _ = self
                    .app
                    .emit("lang-notify", json!({ "method": method, "params": mapped }));
            }
            _ => {}
        }
    }
}

/// LRU 淘汰：表满时停掉最久未用的实例（在途启动的优先不动——它马上就要好，
/// 杀了要重来几分钟；全是 starting 才动最老的，其 launch 会因「实例不在表里」自行退场）。
/// 被停实例的 session 经 `old` 交回调用方 shutdown（锁外杀进程）。
fn evict_for(run: &mut crate::lang::LangRun, incoming: &Path, old: &mut Vec<Arc<LangSession>>) {
    if run.instance(incoming).is_some() || run.instances.len() < LANG_INSTANCE_MAX {
        return;
    }
    let pos = run
        .instances
        .iter()
        .position(|i| i.evictable())
        .unwrap_or(0);
    let victim = run.instances.remove(pos);
    if let Some(s) = victim.session {
        old.push(s);
    }
}

/// `lang_start` 本次要做的事（决策在锁内做完，耗时动作在锁外）。
enum StartStep {
    /// 直接复用现有实例：进程与索引都不动，只把焦点/当前页模块改过来。
    Reuse(LangStatus),
    /// 把新工程并进正在跑的实例（同一工作区内的兄弟工程）。
    Grow,
    /// 清残留 → 淘汰 → 登记占位，然后走 `launch`。
    Start {
        old: Vec<Arc<LangSession>>,
        epoch: u64,
    },
}

/// 工程根所属的工作区目录：优先用配置里的 `workspace_dir`，否则取父目录
/// （与导入/显示同一口径，见 `workspace_projects::workspace_dir_of`）。
///
/// 用途只有一个：判断两个工程根是不是**同一个工作区**——是就并进同一个实例，
/// 不是（用户换了工作区）就停掉旧实例重来。
fn workspace_of(root: &Path, cfg: &AppConfig) -> PathBuf {
    crate::workspace_projects::workspace_dir_of(root, cfg.workspace_dir.as_deref())
        .unwrap_or_else(|| root.to_path_buf())
}

/// 清掉覆盖 `root` 的残留实例 + 淘汰挡住位置的实例 + 登记占位。
fn plan_new_instance(run: &mut crate::lang::LangRun, root: &Path, module: &str) -> StartStep {
    let mut old: Vec<Arc<LangSession>> = Vec::new();
    if let Some(inst) = run.instance_mut(root) {
        inst.cancel_epoch += 1; // 作废可能存在的在途 launch
                                // 🔴 删表要按**身份根**，不能按 `root`：`instance_mut` 是「覆盖 root」，
                                // 若 root 只是被并入的兄弟工程，身份根是另一个名字——按 root 删不掉，
                                // 结果留下一个 session 已摘、状态还是 ready 的幽灵实例（挡住新实例的位置）。
        let ident = inst.root.clone();
        if let Some(s) = inst.session.take() {
            old.push(s);
        }
        run.instances.retain(|i| i.root != ident);
    }
    evict_for(run, root, &mut old);
    run.instances.push(LangInstance::placeholder(
        root.to_path_buf(),
        module.to_string(),
    ));
    run.sync_focus();
    StartStep::Start { old, epoch: 0 }
}

fn start_blocking(
    app: tauri::AppHandle,
    state: Arc<AppState>,
    root: PathBuf,
    module: String,
    home: NcHome,
    xmx_mb: u32,
    shadow: ShadowMode,
) -> Result<LangStatus, String> {
    // ensure(root, module)：一个工作区一个实例，三种情形分别处理。
    // - 覆盖了这个根：flat 直接复用（只更新「当前页模块」），single 换模块 = 重启；
    // - 同工作区的兄弟工程：**并进现有实例**（`didChangeWorkspaceFolders`），不另起进程；
    // - 别的工作区 / 残留 / 全新：清残留 → 淘汰 → 占位 → launch。
    //
    // 冷导要几分钟，期间用户会继续点别的文件，每次都会再发一个 `lang_start`：
    // 不先占位的话每个请求都会判定「没有实例」→ 新建/杀进程，永远导不完。
    let cfg = state.config.blocking_read().clone();
    let step = {
        let mut run = lock_lang(&state);
        // 工作区单实例（LANG_INSTANCE_MAX = 1）：表里最多一个活实例，先看它够不够用。
        // 这里不能用 `run.instance(&root)`——那个是「覆盖 root 的实例」，
        // 兄弟工程还没并进来时它返回 None，会被误判成「需要新拉起」。
        let live = run.instances.iter().position(|i| i.alive());
        match live {
            Some(idx) => {
                let covers = run.instances[idx].covers(&root);
                let same_ws =
                    workspace_of(&run.instances[idx].root, &cfg) == workspace_of(&root, &cfg);
                if covers {
                    let same_scope =
                        shadow == ShadowMode::Flat || run.instances[idx].module == module;
                    if !same_scope {
                        // single 换模块 = 重启（已验证的做法；在原进程里换 classpath 未验证）
                        let inst = &mut run.instances[idx];
                        inst.cancel_epoch += 1; // 作废可能存在的在途 launch
                        inst.module = module.clone();
                        inst.status = LangStatus {
                            state: "starting".into(),
                            root: Some(root.to_string_lossy().into_owned()),
                            module: Some(module.clone()),
                            message: "正在准备…".into(),
                            ..LangStatus::stopped()
                        };
                        // 🔴 映射表随旧会话一起作废，`roots` 必须跟着缩回本根：
                        // 留着已并入的兄弟工程会让路由把它们判成「已覆盖」，
                        // 把请求送进一个没有这些映射的新会话（影子 URI 漏到前端，
                        // 补全/跳转静默失效）。`pending` 保留——launch 登记完会话会重新并入。
                        inst.roots.clear();
                        inst.roots.push(root.clone());
                        let old = inst.session.take().into_iter().collect();
                        StartStep::Start {
                            old,
                            epoch: inst.cancel_epoch,
                        }
                    } else {
                        let inst = &mut run.instances[idx];
                        if inst.module != module {
                            // flat 换页：只改「当前页」标签，进程与索引都不动
                            inst.module = module.clone();
                            inst.status.module = Some(module.clone());
                        }
                        // 焦点 = 当前编辑的根：前端按 `status.root` 判「这条状态是不是我的」
                        inst.status.root = Some(root.to_string_lossy().into_owned());
                        run.touch(&root);
                        run.sync_focus();
                        StartStep::Reuse(run.status.clone())
                    }
                } else if same_ws {
                    if run.instances[idx].session.is_some() {
                        StartStep::Grow
                    } else {
                        // 还在拉起：这时没有会话可以发 `didChangeWorkspaceFolders`，
                        // 先排队，`launch` 登记完会话后按序并入。
                        {
                            let inst = &mut run.instances[idx];
                            if !inst.pending.iter().any(|(r, _)| r == &root) {
                                inst.pending.push((root.clone(), module.clone()));
                            }
                            inst.status.module = Some(module.clone());
                            // 焦点跟着「刚打开的工程」走，否则返回给前端的 status 还指着旧工程
                            inst.status.root = Some(root.to_string_lossy().into_owned());
                        }
                        run.sync_focus();
                        StartStep::Reuse(run.status.clone())
                    }
                } else {
                    // 别的工作区：旧实例留着只会白占内存，停掉按新根重来
                    plan_new_instance(&mut run, &root, &module)
                }
            }
            None => plan_new_instance(&mut run, &root, &module),
        }
    };
    let (old, epoch) = match step {
        StartStep::Reuse(status) => {
            let _ = app.emit("lang-status", status.clone());
            return Ok(status);
        }
        StartStep::Grow => {
            let _cache = state
                .language_cache
                .read()
                .unwrap_or_else(|error| error.into_inner());
            return grow_blocking(&app, &state, &root, &module, &home, shadow);
        }
        StartStep::Start { old, epoch } => (old, epoch),
    };
    let _ = app.emit("lang-status", lock_lang(&state).status.clone());
    // 旧会话的进程在锁外杀（shutdown 走管道写入，可能阻塞）
    for s in old {
        s.client.shutdown();
    }
    // A cancelled launch can still prepare files after its visible state is stopped.
    let _cache = state
        .language_cache
        .read()
        .unwrap_or_else(|error| error.into_inner());
    if lock_lang(&state).instance(&root).map(|i| i.cancel_epoch) != Some(epoch) {
        return Err(CANCELLED.into());
    }
    match launch(&app, &state, &root, &module, &home, xmx_mb, shadow) {
        Ok(st) => Ok(st),
        Err(e) if e == CANCELLED => Err(e), // 取消不是失败：状态已由 stop_now 置成 stopped
        Err(e) => {
            set_instance_status(
                &app,
                &state,
                &root,
                LangStatus {
                    state: "error".into(),
                    root: Some(root.to_string_lossy().into_owned()),
                    module: Some(module),
                    message: e.clone(),
                    ..LangStatus::stopped()
                },
            );
            Err(e)
        }
    }
}

/// 把一个兄弟工程**并进正在跑的实例**：生成它的影子工程 → 追加映射 → 通知 jdt.ls。
///
/// 为什么不像以前那样另起一个 jdt.ls：
/// - jdt.ls 的 `-data` 是 Equinox 工作区，两个进程指向同一份会损坏（B8 踩过：
///   共抢 configuration 目录，启动即崩）；所以「多实例共享索引」这条路走不通；
/// - 而一个实例本身就能同时服务多个工程根（`workspace/didChangeWorkspaceFolders`
///   在 0.57 上实测可用，见 `docs/多工程语言服务-行业对标与轻量化方案-2026-11-28.md`）。
///
/// 顺序不能反：影子目录必须先有 `.project`/`.classpath`，否则 jdt.ls 收到 folder
/// 会按空目录处理，工程根本没被导入（实测会退化成 invisible project）。
fn grow_blocking(
    app: &tauri::AppHandle,
    state: &Arc<AppState>,
    root: &Path,
    module: &str,
    home: &NcHome,
    shadow: ShadowMode,
) -> Result<LangStatus, String> {
    let (session, prev) = {
        let run = lock_lang(state);
        let inst = run
            .instances
            .iter()
            .find(|i| i.alive())
            .ok_or("代码智能未运行")?;
        let session = inst
            .session
            .clone()
            .ok_or("代码智能正在拉起，稍后会自动把该工程并进来")?;
        (session, inst.status.clone())
    };
    // 影子工程要和编译/启动用同一份覆盖表（否则编辑器能解析、真编译找不到）
    let overrides = {
        let cfg = state.config.blocking_read();
        crate::eclipse_cp::active_overrides(&cfg.linked_overrides)
    };
    let base = state.config_dir.join("lang");
    let shadow_dir = shadow_dir_for(&base, root);
    let flat_modules: Vec<String> = if shadow == ShadowMode::Flat {
        shadow::workspace_modules(root)
    } else {
        Vec::new()
    };
    // 类索引直接复用现成的那份（同一个 NC home，不重扫）：
    // 新工程自己的补充 jar 这次不带（`extra_jars` 是「按编译报错补出来的」），
    // 缺了只会让极少数冷门类跳不过去，不影响工程本身可编译可解析。
    let index = session
        .completion_catalog
        .as_ref()
        .map(|(index, _, _)| index.clone())
        .ok_or("代码智能尚未就绪，稍后会自动把该工程并进来")?;
    let project = shadow::generate(&ShadowSpec {
        workspace_root: root,
        module,
        nc_home: Path::new(&home.root),
        shadow_dir: &shadow_dir,
        index: &index,
        extra_jars: &[],
        overrides: &overrides,
        extra_modules: (shadow == ShadowMode::Flat).then_some(flat_modules.as_slice()),
    })?;
    let pairs: Vec<(PathBuf, PathBuf)> = project
        .modules
        .iter()
        .map(|m| (root.join(m), shadow_dir.join(m)))
        .collect();
    session.grow(pairs);
    // 路由按 `roots` 最长匹配：先登记，后发通知（顺序不影响结果，但状态要能对上）
    let added = match lock_lang(state).instances.iter_mut().find(|i| i.alive()) {
        Some(inst) => {
            let added = !inst.covers(root);
            if added {
                inst.roots.push(root.to_path_buf());
            }
            inst.module = module.to_string();
            added
        }
        None => false,
    };
    let name = root
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let folder_uri = crate::lsp::path_to_uri(&shadow_dir.to_string_lossy());
    if let Err(e) = session.client.notify(
        "workspace/didChangeWorkspaceFolders",
        json!({ "event": { "added": [{ "uri": folder_uri, "name": name }], "removed": [] } }),
    ) {
        // 🔴 通知没发出去就要把刚登记的根撤掉：留着的话后续 `lang_start` 会判
        // 「已覆盖」直接复用，用户就再也等不到这个工程的补全了（只能整体重启）。
        if added {
            if let Some(inst) = lock_lang(state).instances.iter_mut().find(|i| i.alive()) {
                inst.roots.retain(|r| r != root);
            }
        }
        return Err(format!("通知 jdt.ls 并入工程失败: {e}"));
    }
    // 不把 state 改成 indexing：jdt.ls 已经在 running，它不会再发 ServiceReady，
    // 置成 indexing 会让状态栏永远停在「正在建立索引」。保持原状态，只改文案——
    // 期间它仍会照常推 `language/status` 进度，导入完成后这些提示自然消失。
    let mut status = prev;
    status.root = Some(root.to_string_lossy().into_owned());
    status.module = Some(module.to_string());
    status.message = format!("正在导入工程 {name}…");
    status.stage = "导入工程".into();
    status.progress = None;
    status.source_files = project.source_files;
    status.jar_count = project.jar_count;
    set_instance_status(app, state, root, status.clone());
    log::info!(
        "已并入工程 {}（{} 个模块，{} 个源文件）",
        root.display(),
        project.modules.len(),
        project.source_files
    );
    Ok(status)
}

// 磁盘布局（索引缓存目录 / 影子工程目录 / LRU 淘汰）拆在同目录的 `lang_cache_paths.rs`：
// 那部分只算路径、只删目录，与语言服务状态无关；按根分的主线放在一起才看得清。
// 判据与命名风格的详细说明都在那边，这里只负责用。
use super::lang_cache_paths::{
    data_dir_for, now_ms, plain_dir, remove_legacy_data, remove_legacy_shadow, shadow_dir_for,
    stable_hash, touch_and_prune, DATA_KEEP,
};

/// 准备期间被停止/切工作区时的统一错误文案。`start_blocking` 据此**不覆盖**状态：
/// 这不是失败，`stop_now` 已经把状态置成 stopped 了。
const CANCELLED: &str = "启动已取消：准备期间停止或切换了工作区";

fn launch(
    app: &tauri::AppHandle,
    state: &Arc<AppState>,
    root: &Path,
    module: &str,
    home: &NcHome,
    xmx_mb: u32,
    shadow: ShadowMode,
) -> Result<LangStatus, String> {
    // 从这一刻起就算「本次拉起的意图」。下面每一步都可能耗时数秒（扫模块、生成影子工程、
    // 起进程、initialize 握手），期间用户完全可能关掉开关、停这个工程或切到别的工作区。
    // 判据是 per-instance claim 令牌：实例不在表里（被 LRU 淘汰）或 epoch 变了都算取消。
    let cancel_epoch = lock_lang(state)
        .instance(root)
        .map(|i| i.cancel_epoch)
        .ok_or(CANCELLED)?;
    let cancelled = || -> String {
        // 实例没了或令牌变了：在途 launch 自行退场
        CANCELLED.to_string()
    };
    let nc_home = PathBuf::from(&home.root);
    let java = PathBuf::from(&home.java);
    // java = <home>/ufjdk/bin/java.exe，运行时根 = 它的上上级
    let runtime = java
        .parent()
        .and_then(Path::parent)
        .ok_or("无法确定 NC 自带 JDK 的根目录")?
        .to_path_buf();
    let ls_dir = find_jdtls(app, &state.config_dir)?;
    let (index, seed) = cached_index(
        &nc_home,
        &state.config_dir.join("class-index.bin"),
        &super::compile_cmds::seed_key(root, module),
        &|s| {
            if lock_lang(state).instance(root).map(|i| i.cancel_epoch) != Some(cancel_epoch) {
                return;
            }
            set_instance_status(
                app,
                state,
                root,
                LangStatus {
                    state: "starting".into(),
                    root: Some(root.to_string_lossy().into_owned()),
                    module: Some(module.to_string()),
                    message: s.to_string(),
                    ..LangStatus::stopped()
                },
            );
        },
    )?;

    // 覆盖表：影子工程要和编译/启动用同一份（launch 是同步函数，用 blocking_lock）
    let (overrides, workspace) = {
        let cfg = state.config.blocking_read();
        (
            crate::eclipse_cp::active_overrides(&cfg.linked_overrides),
            workspace_of(root, &cfg),
        )
    };
    let base = state.config_dir.join("lang");
    // 影子工程 / stderr / equinox configuration 按**工程根**分（v2 B8）：共用时两个影子
    // 工程的同名录目 junction 会互相踩（静默 corruption），stderr 互相覆盖，equinox
    // 共抢 configuration 目录（启动即崩）。并工程只并 jdt.ls 侧的 folder，影子目录仍各自独立。
    let shadow_dir = shadow_dir_for(&base, root);
    let dir_key = format!("{:016x}", stable_hash(&[&root.to_string_lossy()]));
    let stderr_log = base.join(format!("jdtls-stderr-{dir_key}.log"));
    let osgi_dir = base.join(format!("jdtls-config-{dir_key}"));
    // jdt.ls 的 Equinox 工作区按**工作区目录**存一份（不是按工程根）：
    // 一个实例服务整个工作区的多个工程，索引与 `.projects` 自然共用一份；
    // 按根分的话每并一个兄弟工程就换一份 data 目录，已导入的工程全部白导。
    let data_dir = data_dir_for(&base, &workspace, &nc_home, &ls_dir, shadow);
    std::fs::create_dir_all(&data_dir).map_err(|e| format!("无法创建代码智能目录: {e}"))?;
    let _ = crate::atomic_file::write_atomic(
        &data_dir.join(crate::maintenance_storage::INDEX_OWNER),
        format!("{} · {}", workspace.display(), shadow.as_str()).as_bytes(),
    );
    remove_legacy_data(&base);
    remove_legacy_shadow(&base);
    touch_and_prune(&data_dir, DATA_KEEP, now_ms());

    // flat：一个工程挂全工作区的源根（NC 官方 Eclipse 形态）。清单每次现扫 ——
    // 模块目录会增删，缓存清单过期会让新模块永远进不了索引。
    let flat_modules: Vec<String> = if shadow == ShadowMode::Flat {
        shadow::workspace_modules(root)
    } else {
        Vec::new()
    };
    let project = shadow::generate(&ShadowSpec {
        workspace_root: root,
        module,
        nc_home: &nc_home,
        shadow_dir: &shadow_dir,
        index: &index,
        extra_jars: &seed,
        overrides: &overrides,
        // None = single（回滚路径 / `lang.shadowMode = single`），Some = flat
        extra_modules: (shadow == ShadowMode::Flat).then_some(flat_modules.as_slice()),
    })?;
    // 留下形态与规模：出问题时能一眼看出是 single 还是 flat、挂了多少源根
    log::info!(
        "影子工程（{}）：{} 个模块，{} 个源文件，{} 个 jar",
        root.display(),
        project.modules.len(),
        project.source_files,
        project.jar_count
    );
    // 影子目录被外部工具（备份/复制/还原）展开成真目录时，上面已把旧副本改名挪开。
    // 必须留痕：用户会奇怪自己的目录怎么换了名字。
    if !project.displaced.is_empty() {
        let names: Vec<String> = project
            .displaced
            .iter()
            .map(|(_, to)| {
                to.file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();
        log::warn!(
            "影子目录里有非链接条目（备份/复制工具会把 junction 展开成真目录），已改名保留：{}",
            names.join("、")
        );
        set_instance_status(
            app,
            state,
            root,
            LangStatus {
                state: "starting".into(),
                root: Some(root.to_string_lossy().into_owned()),
                module: Some(module.to_string()),
                message: format!(
                    "影子目录已重建，旧副本保留为 {}",
                    names.first().cloned().unwrap_or_default()
                ),
                ..LangStatus::stopped()
            },
        );
    }
    // 同一份类索引（同一 NC home）在进程内只建一次类名目录，切模块 / 重启语言服务直接复用
    let catalog = crate::java_types::TypeCatalog::shared_cancellable(
        &index,
        &base.join("type-names.json"),
        &|done, total| {
            if lock_lang(state).instance(root).map(|i| i.cancel_epoch) != Some(cancel_epoch) {
                return;
            }
            set_instance_status(
                app,
                state,
                root,
                LangStatus {
                    state: "starting".into(),
                    root: Some(root.to_string_lossy().into_owned()),
                    module: Some(module.into()),
                    message: format!("准备全 NC 类名补全 {done}/{total}…"),
                    ..LangStatus::stopped()
                },
            );
        },
        &|| lock_lang(state).instance(root).map(|i| i.cancel_epoch) != Some(cancel_epoch),
    )
    .ok_or_else(cancelled)?;

    // 换模块时只改「当前页」标签，不动进程与索引（flat）；single 形态下这段与以前一致。
    let real_dir = root.join(module);
    let shadow_module = shadow_dir.join(module);
    // 通道映射：flat 时服务器返回的 URI 可能来自任意一个模块的 junction，
    // 只登记当前模块会让其他模块的路径原样漏回前端（编辑器找不到 model，跳转整体失效）。
    //
    // 🔴 处理器与会话必须共用**同一份** `RootMap`：运行期并进新工程只追加一处，
    // 两边各留副本的话新工程的诊断/跳转会按旧表翻译，影子路径原样漏出。
    let root_pairs: Vec<(PathBuf, PathBuf)> = project
        .modules
        .iter()
        .map(|m| (root.join(m), shadow_dir.join(m)))
        .collect();
    let shared_roots = std::sync::Arc::new(std::sync::RwLock::new(
        crate::lang::RootMap::from_roots(root_pairs),
    ));
    let runtime_s = runtime.to_string_lossy().into_owned();
    // 拉起时快照一次：格式化配置改了不会热更，下次 lang_start（或「重新生成」）生效
    let formatter_xml = state.config.blocking_read().lang_formatter_xml.clone();
    let handler = Handler {
        app: app.clone(),
        state: state.clone(),
        root: root.to_path_buf(),
        module: module.to_string(),
        roots: shared_roots.clone(),
        runtime_home: runtime_s.clone(),
        formatter_xml: formatter_xml.clone(),
        stderr_log: stderr_log.clone(),
        osgi_dir: osgi_dir.clone(),
        generation: {
            let mut run = lock_lang(state);
            let inst = run.instance_mut(root).ok_or_else(cancelled)?;
            inst.generation += 1;
            inst.generation
        },
    };
    let cmd = JdtlsLaunch {
        java_exe: &java,
        ls_dir: &ls_dir,
        data_dir: &data_dir,
        config_dir: &osgi_dir,
        xmx_mb,
        syntax_server: false,
    }
    .command()?;
    let client = LspClient::spawn_with_stderr(cmd, Arc::new(handler), &stderr_log)?;
    let root_s = shadow_dir.to_string_lossy().into_owned();
    // 两个都是可选 bundle：java-debug 管调试，扩展 jar 管类型层级（`ncforge.typeHierarchy`）。
    // 缺哪个都只是对应入口不可用，语言服务照常起，不因此判整机不可用
    let mut bundles: Vec<String> = Vec::new();
    if let Some(p) = java_debug_bundle(&ls_dir) {
        bundles.push(p.to_string_lossy().into_owned());
    }
    if let Some(p) = jdtls_ext_bundle(app) {
        bundles.push(p.to_string_lossy().into_owned());
    }
    if let Err(e) = client.request(
        "initialize",
        build_initialize_params(
            &root_s,
            &runtime_s,
            std::process::id(),
            &bundles,
            formatter_xml.as_deref(),
        ),
        Duration::from_secs(120),
    ) {
        // 失败现场立刻取：进程可能马上被 kill 掉，日志还没写完就只能看到空文件
        let hint = crash_hint(&stderr_log, &osgi_dir);
        client.kill();
        return Err(format!("{e}{hint}"));
    }

    // 先登记会话并置为 indexing，再发 `initialized`。顺序不能反：索引有缓存（重启同一模块）时
    // `ServiceReady` 可能在 `initialized` 后几毫秒就到，那时状态还是 starting 的话处理器会把它丢掉，
    // 状态栏就永远停在「正在建立索引」。
    let status = LangStatus {
        state: "indexing".into(),
        root: Some(root.to_string_lossy().into_owned()),
        module: Some(module.to_string()),
        message: "正在建立索引…".into(),
        // 影子工程刚生成完，jdt.ls 还没发第一条 `language/status`：此时没有百分比，
        // 由后续通知填上（`parse_progress` 认 `NN%` 与 `A/B`）
        progress: None,
        stage: "建立索引".into(),
        source_files: project.source_files,
        jar_count: project.jar_count,
    };
    let session = Arc::new(
        LangSession::new(client, module, &real_dir, &shadow_module)
            .with_shared_roots(shared_roots, shadow_dir.clone())
            .with_completion_catalog(index, catalog, &shadow_dir),
    );
    {
        let mut run = lock_lang(state);
        // 登记前复检停止意图：这几秒里 session 还是 None，stop_now 摘不到东西、
        // 只把状态置成 stopped 就返回了。不复检的话这里会把它改回 indexing，
        // 留一个 700MB 的孤儿进程，而状态栏还宣称「正在建立索引」。
        // 实例被 LRU 淘汰出表同理（ok_or_else(cancelled)）。
        let Some(inst) = run.instance_mut(root) else {
            session.client.kill();
            return Err(cancelled());
        };
        if inst.cancel_epoch != cancel_epoch {
            session.client.kill();
            return Err(cancelled());
        }
        inst.session = Some(session.clone());
        inst.module = module.to_string();
        inst.status = status.clone();
        // 影子工程生成完，这个根才算真的进了工作区
        if !inst.covers(root) {
            inst.roots.insert(0, root.to_path_buf());
        }
        run.sync_focus();
    }
    let _ = app.emit("lang-status", lock_lang(state).status.clone());
    let handshake = session
        .client
        .notify("initialized", json!({}))
        .and_then(|_| {
            session.client.notify(
                "workspace/didChangeConfiguration",
                json!({ "settings": build_settings(&runtime_s, formatter_xml.as_deref()) }),
            )
        });
    if let Err(e) = handshake {
        // 握手一半失败：不能留下一个已登记但不可用的会话和一个孤儿进程
        if let Some(inst) = lock_lang(state).instance_mut(root) {
            inst.session = None;
        }
        let hint = crash_hint(&stderr_log, &osgi_dir);
        session.client.kill();
        return Err(format!("{e}{hint}"));
    }
    // 拉起期间排队等并入的兄弟工程：那时还没有会话可发 `didChangeWorkspaceFolders`。
    // 放在握手之后做——jdt.ls 那时才真正进入可接收 folder 变更的状态。
    // 单个工程并入失败只记日志：主工程的代码智能已经可用，不该因为兄弟工程崩掉。
    let pending: Vec<(PathBuf, String)> = lock_lang(state)
        .instances
        .iter_mut()
        .find(|i| i.alive())
        .map(|i| std::mem::take(&mut i.pending))
        .unwrap_or_default();
    for (r, m) in pending {
        if let Err(e) = grow_blocking(app, state, &r, &m, home, shadow) {
            log::warn!("并入工程 {} 失败: {e}", r.display());
        }
    }
    Ok(status)
}

/// 为 `path` 所在的模块启动代码智能。拉起与握手约 3~5 秒后返回（`indexing`），
/// 真正就绪要等 `lang-status` 事件变成 `ready`（真实 gl 模块首次约 40 秒）。
///
/// v2 B8：`path` 归属哪个工程就在那个根上 ensure 实例（「打开谁编译谁」的语言服务侧），
/// 不再按会话根解析——导入工程的文件同样有代码智能。
#[tauri::command]
pub async fn lang_start(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
) -> Result<LangStatus, String> {
    let cfg = state.config.read().await.clone();
    if !cfg.lang_enabled {
        return Err("代码智能已在设置里关闭".to_string());
    }
    // 多根最长匹配：嵌套工程归更具体的根（与编译同一口径，见 compile_roots）
    let roots = ProjectRoots::load(&state).await?;
    let Some(r) = resolve_in_roots(&roots, &path).await? else {
        return Err(
            "所选路径不在某个工程的模块里（工程根应是 newar 这类包含各模块的目录）".to_string(),
        );
    };
    let home = nc_home::resolve(cfg.nc_home.as_deref())?;
    let xmx = cfg.lang_xmx_mb.unwrap_or(DEFAULT_XMX_MB);
    let shadow = cfg.lang_shadow_mode;
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        start_blocking(app, state, r.root, r.module, home, xmx, shadow)
    })
    .await
    .map_err(|e| format!("后台任务失败: {e}"))?
}

/// 打开工作区后**预热**代码智能：不等用户点第一个 `.java`，直接把 flat 影子工程与
/// jdt.ls 拉起来。冷导实测 154~355 秒，提前开始能让用户第一次按 F12 时少等几分钟。
///
/// 立即返回：冷导几分钟，把它挂在 IPC 上会让前端超时。进度全部走 `lang-status`。
/// 幂等：实例已在本工作区跑着（或正在拉起）就什么都不做，见 `start_blocking`。
///
/// 只在 `flat` 模式下预热：`single` 形态下每次预热都用「工作区里第一个模块」，
/// 用户真正打开的若是别的模块就得重启一次，白导一遍 —— 那是回滚路径，保持老体验。
#[tauri::command]
pub async fn lang_prepare(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<(), crate::app_error::AppError> {
    use crate::app_error::AppError;
    let cfg = state.config.read().await.clone();
    if !cfg.lang_enabled || !cfg.lang_auto_start || cfg.lang_shadow_mode != ShadowMode::Flat {
        return Ok(());
    }
    let (_, root) = workspace_roots(&state)
        .await
        .map_err(|e| AppError::unavailable("lang.prepare.no-workspace", e))?;
    // 🔴 **先踢声明索引，再起 jdt.ls**：索引 ~21s 就能答跳转，jdt.ls 冷导要约 99~355s。
    //    早先只在「第一次 Ctrl+点击」时才建 —— 用户点下去的第一次照样要等，而且这 21s
    //    里每次点击都退回全盘内容搜索。这里 fire-and-forget，不阻塞也不影响 jdt.ls 预热。
    crate::fast_decl::lookup_or_kick(&app, state.inner(), &root, cfg.nc_home.clone());
    // 起始模块：flat 下 `spec.module` 只用于「目录存在且有 .java」的校验，任意一个都行
    let Some(module) = shadow::workspace_modules(&root).into_iter().next() else {
        return Ok(());
    };
    let home = nc_home::resolve(cfg.nc_home.as_deref())
        .map_err(|e| AppError::unavailable("lang.prepare.no-nc-home", e))?;
    let xmx = cfg.lang_xmx_mb.unwrap_or(DEFAULT_XMX_MB);
    let shadow = cfg.lang_shadow_mode;
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(e) = start_blocking(app, state, root, module, home, xmx, shadow) {
            log::info!("代码智能预热未完成：{e}");
        }
    });
    Ok(())
}

/// `workspace/didChangeWatchedFiles` 的变更类型码（LSP `FileChangeType`）。
const FILE_CHANGED: u8 = 2;

/// 把**外部**改动的源文件转成影子 URI 推给 jdt.ls。
///
/// 🔴 必须显式推：影子工程的源根是 junction，jdt.ls 自己监视不到穿透后的改动
/// （2026-11-21 S0 探针：普通目录能自动更新，junction 不能；显式推 junction 侧 URI 有效）。
/// 不推的话 SVN 更新完、别的编辑器保存后，跳转还指着旧内容。
///
/// 节流由调用方负责（`watcher` 已按 350ms 合并成一批），这里不做二次去抖。
/// 服务没在跑时静默返回：下次拉起时 jdt.ls 会全量导入，本来就读的是最新内容。
/// 多实例（v2 B8）：paths 按归属根分组，各实例只收到自己那份。
pub(crate) fn notify_external_changes(app: &tauri::AppHandle, paths: &[String]) {
    if paths.is_empty() {
        return;
    }
    let Some(state) = app.try_state::<Arc<AppState>>() else {
        return;
    };
    // 先按实例分组再放锁：发通知是 IPC 写管道，不该攥着语言服务的全局锁
    let groups: Vec<(Arc<LangSession>, Vec<Value>)> = {
        let run = lock_lang(&state);
        let mut groups: Vec<(Arc<LangSession>, Vec<Value>)> = Vec::new();
        for p in paths {
            let Some(inst) = instance_for_path(&run, p) else {
                continue; // 不在任何已跑实例的工程里：那个工程没在跑代码智能
            };
            let Some(session) = inst.session.clone() else {
                continue; // 实例还在启动中：拉起时会全量导入
            };
            let Ok(uri) = session.shadow_uri_of(p) else {
                continue;
            };
            let change = json!({ "uri": uri, "type": FILE_CHANGED });
            if let Some((_, v)) = groups.iter_mut().find(|(s, _)| Arc::ptr_eq(s, &session)) {
                v.push(change);
            } else {
                groups.push((session, vec![change]));
            }
        }
        groups
    };
    for (session, changes) in groups {
        if let Err(e) = session.client.notify(
            "workspace/didChangeWatchedFiles",
            json!({ "changes": changes }),
        ) {
            log::info!("推送外部改动给代码智能失败（不影响文件本身）：{e}");
        }
    }
}

/// 停掉语言服务实例并把状态置为已停止。
///
/// `root = Some(r)`：只停那个工程（用户点「停止」/「重新生成」——停的是当前编辑的工程）；
/// `None`：停全部（设置里关掉总开关）。
fn stop_now(app: &tauri::AppHandle, state: &AppState, root: Option<&Path>) {
    let old = {
        let mut run = lock_lang(state);
        let targets: Vec<PathBuf> = match root {
            Some(r) => run
                .instance(r)
                .map(|i| i.root.clone())
                .into_iter()
                .collect(),
            None => run.instances.iter().map(|i| i.root.clone()).collect(),
        };
        let mut old = Vec::new();
        for r in targets {
            // 先作废令牌再摘 session：在途 launch 复检时自己退场（见 launch）。
            if let Some(inst) = run.instance_mut(&r) {
                inst.cancel_epoch += 1;
                if let Some(s) = inst.session.take() {
                    old.push(s);
                }
            }
            run.instances.retain(|i| i.root != r);
        }
        run.sync_focus();
        old
    };
    // 杀进程在锁外：shutdown 走管道写入，可能阻塞
    for s in old {
        s.client.shutdown();
    }
    let _ = app.emit("lang-status", lock_lang(state).status.clone());
}

/// 停止语言服务。
///
/// `root` 指定停哪个工程：`None` = 停全部（切工作区、关闭代码智能、退出），
/// `Some(根)` = 停**覆盖这个根的那个实例**。
///
/// 🔴 v3 起一个实例服务整个工作区（`LANG_INSTANCE_MAX = 1`），所以 `Some(根)` 实际上是
/// 「停掉这个工作区的语言服务」——多个工程共用一份索引，单独停一个工程没有意义
/// （停掉的索引正是别的工程在用的）。要「只重启这个工程」的语义得改成
/// `didChangeWorkspaceFolders` 摘除 + 重新并入，目前没人需要。
///
/// 🔴 不能默认「停焦点」：切过工作区后旧实例还在跑，
/// 而 `lang_cache::in_use` 是「任一个活着就算忙」——「清理索引缓存」会一直报
/// 「代码智能正在运行」，界面上又没有入口能停掉非焦点实例。
#[tauri::command]
pub async fn lang_stop(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    root: Option<String>,
) -> Result<(), String> {
    let state = state.inner().clone();
    let target = root
        .map(|r| r.trim().to_string())
        .filter(|r| !r.is_empty())
        .map(PathBuf::from);
    tauri::async_runtime::spawn_blocking(move || stop_now(&app, &state, target.as_deref()))
        .await
        .map_err(|e| format!("后台任务失败: {e}"))
}

/// 重新生成影子工程：停掉焦点实例 → 清掉它的 jdt.ls 工作区缓存 → 重新拉起。
/// 用于模块目录结构变了、或 jdt.ls 的索引看起来不对的时候。
#[tauri::command]
pub async fn lang_regenerate(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<LangStatus, String> {
    let cfg = state.config.read().await.clone();
    if !cfg.lang_enabled {
        return Err("代码智能已在设置里关闭".to_string());
    }
    // 重建的对象是焦点实例（用户当前编辑的工程）：它的根与「当前页模块」
    let (root, module) = lock_lang(&state)
        .focus()
        .map(|i| (i.root.clone(), i.module.clone()))
        .ok_or_else(|| "还没有打开过 .java 文件，没有可重建的工程".to_string())?;
    let home = nc_home::resolve(cfg.nc_home.as_deref())?;
    let xmx = cfg.lang_xmx_mb.unwrap_or(DEFAULT_XMX_MB);
    let shadow = cfg.lang_shadow_mode;
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        stop_now(&app, &state, Some(&root));
        // 清掉这**整个工作区**的 jdt.ls 缓存（一个实例服务全区，索引也是全区一份）。
        // 进程已停，没有人占着这个目录；目录里没有 junction，递归删除是安全的。
        if let Ok(ls_dir) = find_jdtls(&app, &state.config_dir) {
            let _cache = state
                .language_cache
                .write()
                .unwrap_or_else(|error| error.into_inner());
            let base = state.config_dir.join("lang");
            let workspace = {
                let cfg = state.config.blocking_read();
                workspace_of(&root, &cfg)
            };
            let dir = data_dir_for(&base, &workspace, Path::new(&home.root), &ls_dir, shadow);
            if plain_dir(&dir) {
                let _ = std::fs::remove_dir_all(&dir);
            }
        }
        start_blocking(app, state, root, module, home, xmx, shadow)
    })
    .await
    .map_err(|e| format!("后台任务失败: {e}"))?
}

/// 代码智能设置的局部更新。字段名与 `AppConfig` 一致（snake_case）。
#[derive(Debug, serde::Deserialize)]
pub struct LangConfigPatch {
    #[serde(default)]
    pub lang_enabled: Option<bool>,
    #[serde(default)]
    pub lang_auto_start: Option<bool>,
    /// 内存上限（MB）。`0` = 恢复默认（用 0 表示「清空」，避免 JSON 里区分缺省与 null）。
    #[serde(default)]
    pub lang_xmx_mb: Option<u32>,
    /// 影子工程形态（`flat` / `single`）。改了**不会**动正在跑的实例，下次拉起生效。
    #[serde(default)]
    pub lang_shadow_mode: Option<ShadowMode>,
    /// 精确解析（常驻 binding resolver）开关。改了立即生效：关掉之后下一条查询
    /// 就回空（前端退回内容搜索），已起的 JVM 留给空闲回收，不主动杀。
    #[serde(default)]
    pub lang_binding_resolver: Option<bool>,
    /// Eclipse formatter XML 的本地路径。空串 = 清除（回到 jdt.ls 默认风格）。
    /// 改了不影响正在跑的实例，下次拉起生效。
    #[serde(default)]
    pub lang_formatter_xml: Option<String>,
}

/// 改代码智能的设置。内存上限越界时明确报错；关掉总开关时顺手停掉正在跑的 jdt.ls。
/// 改内存上限不会重启正在跑的进程，下次拉起（或点「重新生成」）时生效。
#[tauri::command]
pub async fn lang_config_set(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    patch: LangConfigPatch,
) -> Result<AppConfig, String> {
    let xmx = match patch.lang_xmx_mb {
        Some(0) => Some(None),
        Some(mb) => Some(Some(validate_xmx(mb)?)),
        None => None,
    };
    let cfg = state
        .update_config(move |cfg| {
            if let Some(v) = patch.lang_enabled {
                cfg.lang_enabled = v;
            }
            if let Some(v) = patch.lang_auto_start {
                cfg.lang_auto_start = v;
            }
            if let Some(v) = xmx {
                cfg.lang_xmx_mb = v;
            }
            if let Some(v) = patch.lang_shadow_mode {
                cfg.lang_shadow_mode = v;
            }
            if let Some(v) = patch.lang_binding_resolver {
                cfg.lang_binding_resolver = v;
            }
            if let Some(v) = patch.lang_formatter_xml {
                let trimmed = v.trim();
                cfg.lang_formatter_xml = if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed.to_string())
                };
            }
            Ok(())
        })
        .await?;
    if !cfg.lang_enabled {
        let state = state.inner().clone();
        tauri::async_runtime::spawn_blocking(move || stop_now(&app, &state, None)) // 关总开关：停全部实例
            .await
            .map_err(|e| format!("后台任务失败: {e}"))?;
    }
    Ok(cfg)
}

#[tauri::command]
pub fn lang_status(state: tauri::State<'_, Arc<AppState>>) -> LangStatus {
    // 焦点实例的状态镜像；没有实例 = stopped
    lock_lang(&state).status.clone()
}

/// 取目标实例的会话，并把 `path`（真实文件路径）换成影子工程 URI 填进参数。
///
/// 多实例（v2 B8）路由：给了 `path` 就按它的归属根找实例（最长匹配，见
/// `instance_for_path`）——影子 URI 是按实例的根算的，路由错了映射全错；
/// 没给 `path` 的请求（少数 workspace 级命令）走焦点实例。
fn prepare(
    state: &AppState,
    path: Option<&str>,
    params: &Value,
) -> Result<(Arc<LangSession>, Value), String> {
    let session = {
        let run = lock_lang(state);
        let inst = match path {
            Some(p) => instance_for_path(&run, p),
            None => run.focus(),
        };
        inst.and_then(|i| i.session.clone())
    }
    .ok_or_else(|| "代码智能未运行".to_string())?;
    let mut p = session.to_server(params);
    if let Some(path) = path {
        let uri = session.shadow_uri_of(path)?;
        fill_document_uris(&mut p, &uri);
    }
    Ok((session, p))
}

/// 把 `uri` 填进参数里所有「目标文档」的位置。
///
/// 两种写法都要填：顶层 `textDocument` 是补全 / 跳转 / 重命名这类请求；里层
/// `context.textDocument` 是 codeAction 与 `java/getRefactorEdit` 这类把
/// `CodeActionParams` 塞进参数的请求。前端给的 `file://` 字符串由 Monaco 生成，
/// 盘符冒号是 `%3A`，与 `path_to_uri` 的形态对不上，靠前缀替换换不掉，只能按
/// `path` 重算。
fn fill_document_uris(p: &mut Value, uri: &str) {
    if let Some(td) = p.get_mut("context").and_then(|c| c.get_mut("textDocument")) {
        if td.is_object() {
            td["uri"] = Value::String(uri.to_string());
        }
    }
    // `java/findLinks` 的 `position` 是完整的 TextDocumentPositionParams，文档在 position.textDocument 里
    if let Some(td) = p
        .get_mut("position")
        .and_then(|c| c.get_mut("textDocument"))
    {
        if td.is_object() {
            td["uri"] = Value::String(uri.to_string());
        }
    }
    // 自定义命令（`ncforge.typeHierarchy`）把目标文档放在第一个参数里。
    // 只在**已经给了 uri 键**时覆盖：别的 executeCommand 参数对象不该被塞进一个多余的字段。
    if let Some(first) = p.get_mut("arguments").and_then(|a| a.get_mut(0)) {
        if first.get("uri").is_some_and(Value::is_string) {
            first["uri"] = Value::String(uri.to_string());
        }
    }
    p["textDocument"]["uri"] = Value::String(uri.to_string());
}

/// 透传一个 LSP 请求。`path` 给出时按它填 `textDocument.uri`；结果里的影子 URI 会换回真实路径。
#[tauri::command]
pub async fn lang_request(
    state: tauri::State<'_, Arc<AppState>>,
    method: String,
    path: Option<String>,
    params: Value,
    timeout_ms: Option<u64>,
) -> Result<Value, String> {
    if method == "ncforge/resolveTypeCompletion" && path.is_none() {
        return Err("加载 NC 类型必须提供当前模块的真实文件路径".into());
    }
    if method == "workspace/executeCommand" && params["command"] == "ncforge.includeType" {
        return Err("NC 类型依赖只能通过受控类型补全加载".into());
    }
    let (session, p) = prepare(&state, path.as_deref(), &params)?;
    // 夹住：0 会让请求发出去就判定超时（前端拿到的错误是"超时"而不是真实原因），
    // 过大的值则让一个卡死的 jdt.ls 调用长期占着工作线程。
    let timeout = Duration::from_millis(timeout_ms.unwrap_or(30_000).clamp(1_000, 120_000));
    // 跳转改写要用的工作区根：必须在 async 体里取（配置是 tokio  RwLock），
    // 取不到就传 None —— 改写整段跳过，跳转退回 jdt.ls 原结果，不会更差。
    let nav_root = if crate::nav_source::is_nav_method(&method) {
        let root = state.config.read().await.workspace_root.clone();
        root.map(|r| (PathBuf::from(r), state.config_dir.join("type-index")))
    } else {
        None
    };
    tauri::async_runtime::spawn_blocking(move || {
        if method == "ncforge/typeCompletion" {
            return Ok(crate::java_type_completion::candidates(&session, &p));
        }
        if method == "ncforge/resolveTypeCompletion" {
            return crate::java_type_completion::resolve(&session, &p, timeout);
        }
        if method == "completionItem/resolve" {
            return crate::java_type_completion::resolve_item(&session, &p, timeout);
        }
        let out = session.client.request(&method, p, timeout)?;
        let out = session.from_server(&out);
        Ok(prefer_workspace_source(out, &method, &session, nav_root))
    })
    .await
    .map_err(|e| format!("后台任务失败: {e}"))?
}

/// 跳转结果里指向 jar/class 的目标，若工作区有同名源码就换成源码位置。
///
/// 🔴 为什么必须在后端做（2026-11-17）：影子工程只 junction 当前模块
/// （`shadow::generate`），跨模块的类在 jdt.ls 眼里只有字节码，`definition` 只返回
/// **一条** `jdt://` —— 前端排序排不出第二条。而工作区类型索引覆盖全部模块，
/// 这里查一次表就能把它换成真实 `.java`。索引没建好 / 没命中一律原样返回。
fn prefer_workspace_source(
    out: Value,
    method: &str,
    session: &LangSession,
    nav_root: Option<(PathBuf, PathBuf)>,
) -> Value {
    if !crate::nav_source::is_nav_method(method) {
        return out;
    }
    let Some((root, cache_dir)) = nav_root else {
        return out;
    };
    // 不阻塞：一份索引都没有时 shared_opt 起后台构建并返回 None，本次跳转照旧走 jar。
    let Some(index) = crate::workspace_types::shared_opt(&root, &cache_dir) else {
        return out;
    };
    let module = session.module().to_string();
    let (rewritten, n) = crate::nav_source::rewrite(&out, &module, &|fqcn| index.exact(fqcn));
    if n > 0 {
        // debug 而不是 info：Ctrl+点击是高频操作，info 会把状态日志刷满。
        log::debug!("[nav] {method}: {n} 个 jar 目标改写为工作区源码（当前模块 {module}）");
    }
    rewritten
}

/// `java.project.provideSemanticTokens` 的参数：0.57 只认影子工程 URI 这一个字符串参数。
pub fn semantic_tokens_params(shadow_uri: &str) -> Value {
    json!({
        "command": "java.project.provideSemanticTokens",
        "arguments": [shadow_uri],
    })
}

/// 语义着色：jdt.ls 0.57 没有标准 LSP 的 `textDocument/semanticTokens/full`，只挂了
/// `java.project.provideSemanticTokens` 这个 executeCommand（返回 5 元组增量流，见
/// `tests/semantic_tokens_live.rs`）。参数要影子工程 URI，前端只认真实路径，换算放这里。
#[tauri::command]
pub async fn lang_semantic_tokens(
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
) -> Result<Value, String> {
    // 按 path 归属根路由（与 lang_request 同一套判据）
    let session = {
        let run = lock_lang(&state);
        instance_for_path(&run, &path).and_then(|i| i.session.clone())
    }
    .ok_or_else(|| "代码智能未运行".to_string())?;
    let uri = session.shadow_uri_of(&path)?;
    tauri::async_runtime::spawn_blocking(move || {
        session.client.request(
            "workspace/executeCommand",
            semantic_tokens_params(&uri),
            Duration::from_secs(30),
        )
    })
    .await
    .map_err(|e| format!("后台任务失败: {e}"))?
}

/// 透传一个 LSP 通知（didOpen / didChange / didClose 等）。
///
/// 写成 `async`：Tauri 的同步命令跑在主线程，jdt.ls 万一不再读管道（忙于索引、卡死），
/// 写 stdin 会阻塞，整个界面跟着冻住。换成 async 就只卡一个工作线程。
/// 真正的写入还要再进 `spawn_blocking`——只标 `async` 仍会占住 async 运行时线程，
/// 管道卡死时连查询类命令一起排队。
#[tauri::command]
pub async fn lang_notify(
    state: tauri::State<'_, Arc<AppState>>,
    method: String,
    path: Option<String>,
    params: Value,
) -> Result<(), String> {
    let (session, p) = prepare(&state, path.as_deref(), &params)?;
    tauri::async_runtime::spawn_blocking(move || session.client.notify(&method, p))
        .await
        .map_err(|e| format!("后台任务失败: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    // 只在这里用到：生产代码不读那个时间戳文件（只写），别让顶层 import 变成 unused。
    use super::super::lang_cache_paths::DATA_STAMP;
    use std::fs;

    #[test]
    fn 索引缓存按工作区与环境隔离() {
        let base = Path::new("C:\\cfg\\lang");
        let ws = Path::new("C:\\work\\aier\\newar");
        let home = Path::new("D:\\ncc\\1909home");
        let ls = Path::new("C:\\cfg\\jdtls-1.40");
        let a = data_dir_for(base, ws, home, ls, ShadowMode::Flat);
        // 同一组参数必须落到同一目录（关掉再开才能复用），大小写不影响
        assert_eq!(
            a,
            data_dir_for(
                base,
                Path::new("c:\\WORK\\aier\\newar"),
                home,
                ls,
                ShadowMode::Flat
            )
        );
        assert!(a.starts_with(base.join("jdtls-ws")));
        // 目录名用工作区末段：给人看的部分是 `newar-<指纹>`
        assert!(a
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("newar-"));
        // 工作区 / NC home / jdt.ls 版本 / 形态任一变化都换目录
        assert_ne!(
            a,
            data_dir_for(
                base,
                Path::new("C:\\work\\other"),
                home,
                ls,
                ShadowMode::Flat
            )
        );
        assert_ne!(
            a,
            data_dir_for(
                base,
                ws,
                Path::new("D:\\ncc\\nc65home"),
                ls,
                ShadowMode::Flat
            )
        );
        assert_ne!(
            a,
            data_dir_for(
                base,
                ws,
                home,
                Path::new("C:\\cfg\\jdtls-1.41"),
                ShadowMode::Flat
            )
        );
        // flat 与 single 的工程形态不同，jdt.ls 会按旧 .classpath 缓存工程结构 ⇒ 必须换目录
        assert_ne!(a, data_dir_for(base, ws, home, ls, ShadowMode::Single));
        // 🔴 模块不在签名里，是编译期保证：flat 下一个实例覆盖全工作区，按模块分会各导一遍
        //    全工作区（3~6 分钟 × 63），比按模块切工程还慢。
        // 工作区名里的怪字符不能跑出缓存根
        let odd = data_dir_for(
            base,
            Path::new("C:\\x\\..\\x y"),
            home,
            ls,
            ShadowMode::Flat,
        );
        assert_eq!(odd.parent().unwrap(), base.join("jdtls-ws"));
    }

    #[test]
    fn 索引缓存只留最近用过的几份() {
        let base = temp("data-prune");
        let ws = base.join("jdtls-ws");
        let dirs: Vec<PathBuf> = (0..6).map(|i| ws.join(format!("m{i}"))).collect();
        for (i, d) in dirs.iter().enumerate() {
            fs::create_dir_all(d.join(".metadata")).unwrap();
            fs::write(d.join(DATA_STAMP), (100 + i).to_string()).unwrap();
        }
        // 用最旧的 m0：它变成最新，另外留 m5/m4/m3，m2/m1 被删
        touch_and_prune(&dirs[0], 4, 1000);
        let alive: Vec<bool> = dirs.iter().map(|d| d.is_dir()).collect();
        assert_eq!(alive, [true, false, false, true, true, true]);
        assert_eq!(
            fs::read_to_string(dirs[0].join(DATA_STAMP)).unwrap(),
            "1000"
        );

        // 旧版单份缓存与「上次模块」记录会被清掉
        fs::create_dir_all(base.join("jdtls-data").join(".metadata")).unwrap();
        fs::write(base.join("last-module.txt"), "gl").unwrap();
        // 按根分之前的共用 stderr / equinox configuration 也一并清（新版都带 hash 后缀）
        fs::write(base.join("jdtls-stderr.log"), "old").unwrap();
        fs::create_dir_all(base.join("jdtls-config")).unwrap();
        remove_legacy_data(&base);
        assert!(!base.join("jdtls-data").exists() && !base.join("last-module.txt").exists());
        assert!(!base.join("jdtls-stderr.log").exists() && !base.join("jdtls-config").exists());
        // 新版按根分的那些一个都不能碰
        assert!(base.join("jdtls-ws").is_dir());
        let _ = fs::remove_dir_all(&base);
    }

    fn temp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("ncforge-lang-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    /// 🔴 回归：清理旧版共用 `shadow/` **不能**碰按根分的影子目录。
    ///
    /// B8 首版把新目录建在 `base/shadow/<根名>-<hash>`（也就是旧目录**里面**），
    /// 而 `remove_legacy_shadow` 一进来就 `remove_dir_all(base/shadow)`——启动第二个
    /// 工程（或任何一次 launch）就把别的工程正在用的影子工程整棵摘掉，那个实例的
    /// 补全/诊断/跳转静默失效且不会自愈。两条断言各钉一头：新目录不在旧目录里，
    /// 清理只摘链接、删空才删目录。
    #[test]
    fn 清理旧影子目录不动按根分的那份() {
        let base = temp("legacy-shadow");
        let a = shadow_dir_for(&base, Path::new("C:\\ws\\a"));
        let b = shadow_dir_for(&base, Path::new("C:\\ws\\b"));
        // 目录不能落在 base/shadow 里：那里是「旧版遗留」的判定范围
        assert_eq!(a.parent().unwrap(), base.join("shadow-roots"));
        for d in [&a, &b] {
            fs::create_dir_all(d.join("shadow-bin")).unwrap();
            fs::write(d.join(".project"), "<projectDescription/>").unwrap();
        }

        // 旧版共用目录：只剩实体（链接已摘过的现场）
        let legacy = base.join("shadow");
        fs::create_dir_all(legacy.join("gl")).unwrap();
        fs::write(legacy.join(".classpath"), "<classpath/>").unwrap();
        remove_legacy_shadow(&base);
        assert!(a.join(".project").is_file() && b.join(".project").is_file());
        assert!(legacy.is_dir(), "有实体残留时保守留着，不做 remove_dir_all");

        // 只摘链接：链接目标（用户源码）必须原样在
        let src = base.join("ws-src").join("gl");
        fs::create_dir_all(&src).unwrap();
        fs::write(src.join("A.java"), "class A {}").unwrap();
        let link = legacy.join("gl-linked");
        if shadow::ensure_link(&link, &src, &mut Vec::new()).is_ok() {
            remove_legacy_shadow(&base);
            assert!(!link.exists(), "旧链接要摘掉");
            assert!(src.join("A.java").is_file(), "🔴 绝不能顺着链接删到源码");
        }

        // 删空才删目录
        fs::remove_dir_all(legacy.join("gl")).unwrap();
        fs::remove_file(legacy.join(".classpath")).unwrap();
        remove_legacy_shadow(&base);
        assert!(!legacy.exists(), "清空了就该删掉");
        assert!(a.join(".project").is_file() && b.join(".project").is_file());

        // B8 首版遗留的 <根名>-<hash16>：摘链接后删空
        let stray = legacy.join("c-0123456789abcdef");
        fs::create_dir_all(&stray).unwrap();
        remove_legacy_shadow(&base);
        assert!(!stray.exists() && !legacy.exists());

        let _ = fs::remove_dir_all(&base);
    }

    /// 造一个「该有的都有」的 jdt.ls 目录，只建判定要用的空文件。
    fn fake_jdtls(dir: &Path) {
        let plugins = dir.join("plugins");
        fs::create_dir_all(&plugins).unwrap();
        for n in [
            "org.eclipse.equinox.launcher_1.5.700.v20200207-2156.jar",
            "org.eclipse.jdt.ls.core_0.57.0.202006172108.jar",
            "org.eclipse.osgi_3.15.300.v20200520-1959.jar",
            "org.eclipse.equinox.launcher.win32.win32.x86_64_1.1.1200.v20200508-1552.jar",
        ] {
            fs::write(plugins.join(n), b"").unwrap();
        }
        let cfg = dir.join(if cfg!(windows) {
            "config_win"
        } else {
            "config_linux"
        });
        fs::create_dir_all(&cfg).unwrap();
        fs::write(cfg.join("config.ini"), b"osgi.bundles=x").unwrap();
    }

    /// 命令名与参数形状是钉死的：0.57 的 `SemanticTokensCommand.provide(String)` 只吃
    /// 一个字符串参数，多一个对象就会被服务端当成坏参数（见真机测试）。
    #[test]
    fn 语义着色命令只带影子_uri_一个参数() {
        let p = semantic_tokens_params("file:///D:/shadow/gl/src/A.java");
        assert_eq!(p["command"], "java.project.provideSemanticTokens");
        assert_eq!(p["arguments"], json!(["file:///D:/shadow/gl/src/A.java"]));
    }

    #[test]
    fn 完整目录才算可用() {
        let d = temp("ok");
        fake_jdtls(&d);
        assert!(usable_jdtls(&d).is_ok());
        let _ = fs::remove_dir_all(&d);
    }

    /// 半残目录（复制中断 / cargo clean 后只跑了一半 jdtls:fetch）必须被判定不可用。
    /// 选中它启动的表现是 equinox 在配置区就崩，界面上只有「代码智能不可用」——
    /// 2026-10-30 就是这么排查了半天的。
    #[test]
    fn 半残目录逐项报缺什么() {
        let d = temp("partial");
        let err = usable_jdtls(&d).unwrap_err();
        assert!(err.contains("plugins"), "空目录要指出缺 plugins：{err}");

        fake_jdtls(&d);
        fs::remove_file(
            d.join("plugins")
                .join("org.eclipse.equinox.launcher_1.5.700.v20200207-2156.jar"),
        )
        .unwrap();
        let err = usable_jdtls(&d).unwrap_err();
        assert!(err.contains("equinox 启动 jar"), "{err}");

        fake_jdtls(&d);
        fs::remove_file(
            d.join("plugins")
                .join("org.eclipse.jdt.ls.core_0.57.0.202006172108.jar"),
        )
        .unwrap();
        let err = usable_jdtls(&d).unwrap_err();
        assert!(err.contains("jdt.ls 核心"), "{err}");

        fake_jdtls(&d);
        fs::remove_file(
            d.join("plugins")
                .join("org.eclipse.osgi_3.15.300.v20200520-1959.jar"),
        )
        .unwrap();
        let err = usable_jdtls(&d).unwrap_err();
        assert!(err.contains("OSGi framework"), "{err}");

        fake_jdtls(&d);
        let cfg = d.join(if cfg!(windows) {
            "config_win"
        } else {
            "config_linux"
        });
        fs::remove_file(cfg.join("config.ini")).unwrap();
        let err = usable_jdtls(&d).unwrap_err();
        assert!(err.contains("config.ini"), "{err}");

        let _ = fs::remove_dir_all(&d);
    }

    /// 只有片段 jar（`...launcher.win32...`）不能被当成启动 jar。
    #[test]
    fn 片段_jar_不算启动_jar() {
        let d = temp("fragment");
        fake_jdtls(&d);
        fs::remove_file(
            d.join("plugins")
                .join("org.eclipse.equinox.launcher_1.5.700.v20200207-2156.jar"),
        )
        .unwrap();
        assert!(usable_jdtls(&d).is_err(), "只剩 win32 片段时必须拒绝");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn 尾部日志只取最后几行且截断() {
        let d = temp("tail");
        let f = d.join("x.log");
        let body: String = (1..=50).map(|i| format!("行{i}\n")).collect();
        fs::write(&f, body).unwrap();
        let got = tail_lines(&f, 3).unwrap();
        assert!(got.contains("行48") && got.contains("行50"), "{got}");
        assert!(!got.contains("行1\n") && !got.contains("行47"), "{got}");

        assert!(tail_lines(&d.join("nope.log"), 3).is_none());
        fs::write(&f, b"").unwrap();
        assert!(tail_lines(&f, 3).is_none(), "空文件没有现场可报");
        let _ = fs::remove_dir_all(&d);
    }

    /// 两条线索都没有时不能给个空壳「现场：」，那还不如没有。
    #[test]
    fn 没有现场时_hint_为空() {
        let d = temp("hint");
        assert_eq!(crash_hint(&d.join("a.log"), &d), "");
        fs::write(
            d.join("1793338302103.log"),
            b"!SESSION x\njava.net.UnknownHostException: configuration\n",
        )
        .unwrap();
        let hint = crash_hint(&d.join("a.log"), &d);
        assert!(hint.contains("UnknownHostException"), "{hint}");
        assert!(
            hint.contains("1793338302103.log"),
            "要指出是哪份日志：{hint}"
        );
        let _ = fs::remove_dir_all(&d);
    }

    /// `context.textDocument` 里的 uri 必须一起换：`java/getRefactorEdit`
    /// 的目标文档只在这里，漏了就会拿 Monaco 的 `%3A` 形态去查影子工程，查不到。
    #[test]
    fn fill_document_uris_fills_top_level_and_context() {
        let mut p = serde_json::json!({
            "context": {
                "textDocument": { "uri": "file:///D%3A/ws/A.java" },
                "range": { "start": { "line": 0, "character": 0 } }
            }
        });
        fill_document_uris(&mut p, "file:///tmp/shadow/A.java");
        assert_eq!(p["textDocument"]["uri"], "file:///tmp/shadow/A.java");
        assert_eq!(
            p["context"]["textDocument"]["uri"],
            "file:///tmp/shadow/A.java"
        );
        assert_eq!(p["context"]["range"]["start"]["line"], 0, "其它字段不能动");
    }

    /// `java/findLinks` 把文档放在 `position.textDocument`；普通请求的 `position` 是 LSP 位置（没有 textDocument），不能被塞进去。
    #[test]
    fn fill_document_uris_fills_nested_position_document() {
        let mut nested = serde_json::json!({
            "type": "superImplementation",
            "position": { "textDocument": { "uri": "" }, "position": { "line": 3, "character": 4 } }
        });
        fill_document_uris(&mut nested, "file:///tmp/shadow/A.java");
        assert_eq!(
            nested["position"]["textDocument"]["uri"],
            "file:///tmp/shadow/A.java"
        );
        assert_eq!(nested["position"]["position"]["line"], 3, "位置本身不能动");

        let mut plain = serde_json::json!({ "position": { "line": 3, "character": 4 } });
        fill_document_uris(&mut plain, "file:///tmp/shadow/A.java");
        assert!(plain["position"].get("textDocument").is_none());
        assert_eq!(plain["textDocument"]["uri"], "file:///tmp/shadow/A.java");
    }

    /// `context.textDocument` 不是对象（null / 字符串）时不能建出一个怪结构。
    #[test]
    fn fill_document_uris_leaves_non_object_context_alone() {
        let mut null_ctx = serde_json::json!({ "context": { "textDocument": null } });
        fill_document_uris(&mut null_ctx, "file:///a");
        assert!(null_ctx["context"]["textDocument"].is_null());
        assert_eq!(null_ctx["textDocument"]["uri"], "file:///a");

        let mut no_ctx = serde_json::json!({ "position": { "line": 1 } });
        fill_document_uris(&mut no_ctx, "file:///b");
        assert!(no_ctx.get("context").is_none(), "没有 context 就不要造一个");
        assert_eq!(no_ctx["textDocument"]["uri"], "file:///b");
    }

    /// 自定义命令（类型层级）的目标文档在 `arguments[0].uri`：前端给的是 Monaco 的
    /// `%3A` 形态，必须按 path 重算。没有 uri 键的参数对象不能被塞进多余字段。
    #[test]
    fn fill_document_uris_fills_first_command_argument() {
        let mut p = serde_json::json!({
            "command": "ncforge.typeHierarchy",
            "arguments": [{ "uri": "file:///d%3A/ws/A.java", "line": 3, "character": 6 }]
        });
        fill_document_uris(&mut p, "file:///tmp/shadow/A.java");
        assert_eq!(p["arguments"][0]["uri"], "file:///tmp/shadow/A.java");
        assert_eq!(p["arguments"][0]["line"], 3, "其它字段不能动");

        let mut other = serde_json::json!({
            "command": "java.edit.organizeImports",
            "arguments": [{ "line": 0 }]
        });
        fill_document_uris(&mut other, "file:///tmp/shadow/A.java");
        assert!(
            other["arguments"][0].get("uri").is_none(),
            "没有 uri 键就不要加：那是别的命令的参数"
        );

        let mut no_args = serde_json::json!({ "command": "x" });
        fill_document_uris(&mut no_args, "file:///a");
        assert!(no_args.get("arguments").is_none());
    }
}
