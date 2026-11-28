//! 代码智能（jdt.ls）的会话状态与路径映射。纯逻辑，不依赖 tauri，可单测。
//!
//! 编辑器里打开的是工作副本里的真实文件，jdt.ls 看到的却是影子工程里的 junction 路径
//! （见 `shadow.rs`）。两边的 URI 只差一个前缀，所以：
//! - 发给 jdt.ls 之前：真实模块目录前缀 → 影子模块目录前缀；
//! - jdt.ls 返回之后：影子前缀 → 真实前缀（跳转结果、诊断才能在编辑器里打开真实文件）。
//!
//! 前缀由同一个 `lsp::path_to_uri` 生成，中文/空格的转义两边一致，所以直接做字符串替换。

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;
use serde_json::Value;

use crate::java_types::TypeCatalog;
use crate::lsp::{path_to_uri, LspClient};
use crate::nc_index::ClassIndex;

/// jdt.ls 默认堆上限（MB）。实测 gl 模块实际用 656MB。
pub const DEFAULT_XMX_MB: u32 = 1024;
/// 可设范围。下限：再小 jdt.ls 在 NC 工程上会频繁 OOM；上限：它不需要更多，设大了只会挤掉中间件的内存。
pub const XMX_MIN_MB: u32 = 512;
pub const XMX_MAX_MB: u32 = 4096;

/// 校验用户填的内存上限。
pub fn validate_xmx(mb: u32) -> Result<u32, String> {
    if (XMX_MIN_MB..=XMX_MAX_MB).contains(&mb) {
        Ok(mb)
    } else {
        Err(format!(
            "代码智能的内存上限要在 {XMX_MIN_MB}~{XMX_MAX_MB} MB 之间，当前填的是 {mb}"
        ))
    }
}

/// 语言服务当前状态，前端用 `lang-status` 事件与 `lang_status` 命令读取。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LangStatus {
    /// `stopped` / `starting`（拉起与影子工程生成）/ `indexing`（jdt.ls 在建索引）/ `ready` / `error`
    pub state: String,
    /// 这个状态属于哪个工程根（v2 B8 多实例）。`None` = 没有实例（stopped）。
    pub root: Option<String>,
    pub module: Option<String>,
    /// 给人看的一句话（进度原文或错误原因）。
    pub message: String,
    /// 进度百分比。jdt.ls 的 `language/status` 原文里带 `NN%` 或 `A/B` 时才填，
    /// 拿不到就是 `None`——**不编一个假的百分比**，UI 宁可只显示文字。
    pub progress: Option<u8>,
    /// 阶段中文短语（「启动服务」「导入工程」「建立索引」），由 [`stage_of`] 从原文归纳。
    /// 空串表示这一条状态不值得单独成句（比如 `ServiceReady`）。
    pub stage: String,
    pub source_files: usize,
    pub jar_count: usize,
}

impl LangStatus {
    pub fn stopped() -> Self {
        Self {
            state: "stopped".into(),
            root: None,
            module: None,
            message: String::new(),
            progress: None,
            stage: String::new(),
            source_files: 0,
            jar_count: 0,
        }
    }
}

/// 从 jdt.ls 的状态原文里取百分比。
///
/// 两种格式都见过：`"42% Starting Java Language Server"` 与 `"3/7 Importing projects"`。
/// 取不到就返回 `None`——让 UI 显示「正在建立索引…」而不是一个停在 0% 的假进度条。
pub fn parse_progress(message: &str) -> Option<u8> {
    let bytes = message.as_bytes();
    // NN%
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            let start = i;
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            if bytes.get(i) == Some(&b'%') {
                let n: u32 = message[start..i].parse().ok()?;
                return Some(n.min(100) as u8);
            }
            // A/B
            if bytes.get(i) == Some(&b'/') {
                let done: u32 = message[start..i].parse().ok()?;
                let rest = &message[i + 1..];
                let end = rest
                    .char_indices()
                    .find(|(_, c)| !c.is_ascii_digit())
                    .map(|(k, _)| k)
                    .unwrap_or(rest.len());
                let total: u32 = rest[..end].parse().ok()?;
                // `checked_div` 同时兜住 total = 0：宁可不报进度，也不要一个 NaN/panic
                if let Some(pct) = done.saturating_mul(100).checked_div(total) {
                    return Some(pct.min(100) as u8);
                }
            }
            continue;
        }
        i += 1;
    }
    None
}

/// 把 jdt.ls 的英文阶段原文归纳成一句中文，前端直接拼在「代码智能：」后面。
///
/// 只做确定性关键词匹配，不猜：匹配不到就给空串，让 UI 退回通用文案。
pub fn stage_of(message: &str, kind: &str) -> String {
    if kind == "ServiceReady" {
        return String::new();
    }
    let m = message.to_ascii_lowercase();
    // 顺序有讲究：jdt.ls 在建索引时发的原文是
    // `"66% Starting Java Language Server - Refreshing '/bench'."`——
    // 它同时含 `Starting` 和 `Refreshing`，先判 `refreshing` 才说得对在干什么。
    let hit = if m.contains("refreshing") {
        "建立索引"
    } else if m.contains("import") {
        "导入工程"
    } else if m.contains("starting") || m.contains("start java") {
        "启动服务"
    } else if m.contains("build")
        || m.contains("workspace")
        || m.contains("index")
        || m.contains("search")
    {
        "建立索引"
    } else if m.contains("load") {
        "加载工程"
    } else {
        ""
    };
    hit.to_string()
}

/// 一次运行中的语言服务。
pub struct LangSession {
    pub client: LspClient,
    /// 前端语义上的「当前模块」。flat 下**不再决定映射**，只用于文案与补全目录。
    pub module: String,
    /// 真实目录 ↔ 影子目录（含运行期并进来的其他工程）。消息翻译与路径映射共享同一份。
    roots: SharedRoots,
    /// 影子工程根（`.project` 所在目录）。flat 下是各模块影子目录的共同父目录。
    shadow_root: PathBuf,
    pub completion_catalog: Option<(Arc<ClassIndex>, Arc<TypeCatalog>, PathBuf)>,
}

/// 由 `roots` 派生 URI 前缀对。顺序不影响匹配结果（`swap_one_multi` 取最长）。
fn pairs_of(roots: &[(PathBuf, PathBuf)]) -> Vec<PathPair> {
    roots
        .iter()
        .map(|(real, shadow)| PathPair::new(real, shadow))
        .collect()
}

/// 一个实例覆盖的「真实目录 ↔ 影子目录」全集，**可增长**。
///
/// v2 B8 时它是定长的：一个实例只服务一个工程根，映射表在 `LangSession::new` 时一次算好。
/// 现在一个 jdt.ls 实例可以同时服务多个工程（`workspace/didChangeWorkspaceFolders`
/// 实测 0.57 支持，见 `docs/多工程语言服务-行业对标与轻量化方案-2026-11-28.md`），
/// 新工程是**按需并进来**的，所以映射表要在运行期追加，且必须与消息翻译共享同一份——
/// 各自留一份副本的话，新工程返回的诊断/跳转会按旧表翻译，路径原样漏回前端。
///
/// 读写分离：每条消息只读（`pairs` 已是缓存好的 URI 前缀对），只有并工程时写一次。
#[derive(Default)]
pub struct RootMap {
    roots: Vec<(PathBuf, PathBuf)>,
    pairs: Vec<PathPair>,
}

/// 共享句柄：`LangSession` 与消息处理器各持一份 `Arc`，指向同一个 `RootMap`。
pub type SharedRoots = Arc<std::sync::RwLock<RootMap>>;

impl RootMap {
    /// 从一批（真实目录 ↔ 影子目录）建表。
    pub fn from_roots(roots: Vec<(PathBuf, PathBuf)>) -> Self {
        let pairs = pairs_of(&roots);
        Self { roots, pairs }
    }

    /// 已经登记过的「真实目录 ↔ 影子目录」。
    pub fn roots(&self) -> &[(PathBuf, PathBuf)] {
        &self.roots
    }

    /// 缓存的 URI 前缀对（消息翻译用）。
    pub fn pairs(&self) -> &[PathPair] {
        &self.pairs
    }

    /// 追加一批映射。同一个真实目录重复 ensure 时跳过（幂等）。
    fn extend(&mut self, more: &[(PathBuf, PathBuf)]) {
        for (real, shadow) in more {
            if self.roots.iter().any(|(r, _)| r == real) {
                continue;
            }
            self.roots.push((real.clone(), shadow.clone()));
            self.pairs.push(PathPair::new(real, shadow));
        }
    }
}

/// 读 `SharedRoots`；锁中毒时取回内部值（写侧只做 push，不会留下半截状态）。
pub fn read_roots(map: &SharedRoots) -> std::sync::RwLockReadGuard<'_, RootMap> {
    map.read().unwrap_or_else(|e| e.into_inner())
}

impl LangSession {
    pub fn new(client: LspClient, module: &str, real_dir: &Path, shadow_dir: &Path) -> Self {
        let roots = vec![(real_dir.to_path_buf(), shadow_dir.to_path_buf())];
        Self {
            client,
            module: module.to_string(),
            roots: Arc::new(std::sync::RwLock::new(RootMap::from_roots(roots))),
            shadow_root: shadow_dir.to_path_buf(),
            completion_catalog: None,
        }
    }

    /// flat 形态：一个 jdt.ls 实例覆盖多个模块，映射表要按模块逐条登记。
    ///
    /// `roots` 为空时退化成 `new` 的签名语义（调用方不该传空，这里只是不 panic）。
    /// 影子工程根取第一条影子目录的父目录 —— flat 下所有模块影子都是它的子目录。
    pub fn with_roots(mut self, roots: Vec<(PathBuf, PathBuf)>) -> Self {
        if let Some((_, first_shadow)) = roots.first() {
            self.shadow_root = first_shadow
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or_else(|| first_shadow.clone());
            self.roots = Arc::new(std::sync::RwLock::new(RootMap::from_roots(roots)));
        }
        self
    }

    /// 运行期并入另一个工程：把它的（真实目录 ↔ 影子目录）追加进共享映射表。
    ///
    /// 消息处理器持有同一个 `Arc`，所以追加之后新工程的路径立刻能双向翻译，
    /// 不需要重建会话、也不需要重启进程。
    pub fn grow(&self, more: Vec<(PathBuf, PathBuf)>) {
        self.roots
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .extend(&more);
    }

    /// 用一份**已存在**的共享映射表建会话。
    ///
    /// 处理器要在会话建好之前就拿到映射表（它随 `LspClient` 一起交给进程），
    /// 所以表先建、两边共用同一个 `Arc`——各建一份的话运行期增长只改到一边。
    pub fn with_shared_roots(mut self, roots: SharedRoots, shadow_root: PathBuf) -> Self {
        self.roots = roots;
        self.shadow_root = shadow_root;
        self
    }

    /// 共享映射表句柄（处理器与实例路由都读这一份）。
    pub fn root_map(&self) -> SharedRoots {
        self.roots.clone()
    }

    pub fn with_completion_catalog(
        mut self,
        index: Arc<ClassIndex>,
        catalog: Arc<TypeCatalog>,
        project_root: &Path,
    ) -> Self {
        self.completion_catalog = Some((index, catalog, project_root.to_path_buf()));
        self
    }

    pub fn module(&self) -> &str {
        &self.module
    }

    /// 影子工程根（`.project` 所在目录）。调试器要把源码根报给 java-debug。
    pub fn shadow_root(&self) -> &Path {
        &self.shadow_root
    }

    /// 真实文件路径 → 影子工程里的 URI。不在当前模块内返回 `Err`。
    pub fn shadow_uri_of(&self, real_path: &str) -> Result<String, String> {
        let map = read_roots(&self.roots);
        match find_root(map.roots(), real_path, false) {
            Some((shadow, rel)) => Ok(path_to_uri(&shadow.join(rel).to_string_lossy())),
            None => Err(format!("文件不在当前代码智能工程（{}）内", self.module)),
        }
    }

    /// 发给 jdt.ls 的消息：真实前缀 → 影子前缀。
    pub fn to_server(&self, v: &Value) -> Value {
        swap_prefix_multi(v, read_roots(&self.roots).pairs(), true)
    }

    /// jdt.ls 返回的消息：影子前缀 → 真实前缀。
    pub fn from_server(&self, v: &Value) -> Value {
        swap_prefix_multi(v, read_roots(&self.roots).pairs(), false)
    }

    /// 调试适配器返回的消息：`path` 字段里的影子目录路径 → 真实目录路径。
    ///
    /// DAP 的 `source.path` 是普通文件路径而不是 URI，`from_server` 换不到它，
    /// 栈帧点开就是影子 junction 里的那份副本（编辑器里的标签、断点都对不上）。
    pub fn from_server_paths(&self, v: &Value) -> Value {
        swap_path_fields_multi(v, read_roots(&self.roots).roots())
    }
}

/// 语言服务实例上限。
///
/// **1 个**：一个实例服务整个工作区（跟 Eclipse 的 1 个 JVM / IDEA 的 1 个 JVM /
/// VS Code Java 的 1 个 jdt.ls 一致）。多工程靠 `workspace/didChangeWorkspaceFolders`
/// 按需并进来，不再为每个工程根另起一个 700MB 的进程。
///
/// 历史：B8 时是 3（按「同时跟开发/测试/生产三份代码」估的），代价是切到第 4 个工程
/// 就要淘汰一个、切回去等于重新索引。改成按工作区单实例后这个权衡不存在了。
pub const LANG_INSTANCE_MAX: usize = 1;

/// 一个工作区上的语言服务实例。
///
/// `root` 是**建实例时的那个工程根**（身份，不可变，路由按 `roots` 最长匹配）；
/// `roots` 是它当前覆盖的全部工程根 —— 运行期可以增长（见 `grow`）。
pub struct LangInstance {
    /// 归属根（canonicalize + 去 `\\?\`）：实例身份，不再单独作路由键。
    pub root: PathBuf,
    /// 当前覆盖的全部工程根（`root` 一定在里面，且排第一）。路由与「是否已覆盖」都看它。
    pub roots: Vec<PathBuf>,
    pub session: Option<Arc<LangSession>>,
    pub status: LangStatus,
    /// 前端语义上的「当前页模块」。flat 下**不再决定映射**，只用于文案与
    /// single 形态的复用判据。
    pub module: String,
    /// 每次拉起自增（per-instance）。进程退出回调据此判断「退出的是不是当前这一代」，
    /// 避免旧进程收尾时把刚起来的新会话误判成崩溃。
    pub generation: u64,
    /// 每次**停止请求**自增（per-instance claim 令牌）。
    ///
    /// `launch` 从生成影子工程到登记 session 有几秒窗口，这期间 `session` 还是 `None`：
    /// 只按 session 摘的停止逻辑摘不到东西、直接把状态置成 stopped 就返回了，而 launch
    /// 收尾时不复检停止意图，照常登记 session 并把状态改成 indexing。结果是用户明确关了
    /// 开关或换了工程，一个约 700MB 的 jdt.ls 还在跑。拉起时记下这个计数，登记前比一次，
    /// 对不上（或实例已被淘汰出表）就把刚起的 client 杀掉、不登记。
    pub cancel_epoch: u64,
    /// 拉起期间排队等并入的工程（`(根, 模块)`）：那时还没有 session，无法立刻
    /// `didChangeWorkspaceFolders`。launch 登记完会话后按序处理。
    pub pending: Vec<(PathBuf, String)>,
}

impl LangInstance {
    /// 占位实例：`launch` 之前登记，让同根的后续请求判定「已在途」而复用，
    /// 不会每来一个请求就杀进程重启。
    pub fn placeholder(root: PathBuf, module: String) -> Self {
        Self {
            status: LangStatus {
                state: "starting".into(),
                root: Some(root.to_string_lossy().into_owned()),
                module: Some(module.clone()),
                message: "正在准备…".into(),
                ..LangStatus::stopped()
            },
            roots: vec![root.clone()],
            root,
            session: None,
            module,
            generation: 0,
            cancel_epoch: 0,
            pending: Vec::new(),
        }
    }

    /// 这个实例是否已经覆盖 `root`（在建的那个根算，运行期并进来的也算）。
    pub fn covers(&self, root: &Path) -> bool {
        self.roots.iter().any(|r| r == root)
    }

    /// 在跑或在途。
    pub fn alive(&self) -> bool {
        matches!(
            self.status.state.as_str(),
            "starting" | "indexing" | "ready"
        )
    }

    /// LRU 淘汰时优先不动**在途启动**的：它马上就要好，杀了要重来几分钟。
    /// 全是 starting 时才动在途的（其 launch 会因 epoch 变化自行退场）。
    pub fn evictable(&self) -> bool {
        !matches!(self.status.state.as_str(), "starting")
    }
}

/// 运行态：按归属根键的实例表 + 焦点状态镜像。`AppState.lang` 持有。
///
/// 实例表顺序即 LRU：front = 最久未用，back = 焦点（最近 ensure / use 的实例）。
/// `status` 是焦点实例状态的镜像——`lang-status` 事件与 `lang_status` 命令都读它；
/// 没有任何实例时为 `LangStatus::stopped()`。
pub struct LangRun {
    pub instances: Vec<LangInstance>,
    pub status: LangStatus,
}

impl Default for LangRun {
    fn default() -> Self {
        Self {
            instances: Vec::new(),
            status: LangStatus::stopped(),
        }
    }
}

impl LangRun {
    /// 找**覆盖** `root` 的实例（不再按键精确相等）。
    ///
    /// 单实例服务整个工作区之后，`root` 可能只是实例里后来并进来的一个工程根：
    /// 按精确键查会让「这个工程的请求」找不到实例，于是白白再拉一个进程。
    pub fn instance(&self, root: &Path) -> Option<&LangInstance> {
        self.instances.iter().find(|i| i.covers(root))
    }

    pub fn instance_mut(&mut self, root: &Path) -> Option<&mut LangInstance> {
        self.instances.iter_mut().find(|i| i.covers(root))
    }

    /// 焦点实例（最近使用的；空表 None）。
    pub fn focus(&self) -> Option<&LangInstance> {
        self.instances.last()
    }

    pub fn focus_mut(&mut self) -> Option<&mut LangInstance> {
        self.instances.last_mut()
    }

    /// 把覆盖某个根的实例挪到 LRU 末端（设为焦点）。不存在则忽略。
    pub fn touch(&mut self, root: &Path) {
        if let Some(pos) = self.instances.iter().position(|i| i.covers(root)) {
            let inst = self.instances.remove(pos);
            self.instances.push(inst);
        }
    }

    /// 把焦点实例的状态同步到 `status` 镜像（每次实例状态变化后调）。
    /// 空表时镜像为 stopped。
    pub fn sync_focus(&mut self) {
        self.status = self
            .focus()
            .map(|i| i.status.clone())
            .unwrap_or_else(LangStatus::stopped);
    }
}

/// 按真实文件路径找实例：覆盖根**最长匹配**（大小写不敏感，复用 [`rel_under`]）。
///
/// 一个实例可以覆盖多个工程根，所以匹配是在「全部实例 × 各自覆盖的根」上取最长：
/// 嵌套工程归更具体的根。路由错了映射全错（补全静默失效、跳转指向别的工程的 junction）。
/// path 不属于任何已跑实例返回 `None`：调用方报「代码智能未运行」，前端
/// `ensureLang` 会用同款判据先把它拉起来。
pub fn instance_for_path<'a>(run: &'a LangRun, path: &str) -> Option<&'a LangInstance> {
    let mut best: Option<(usize, &LangInstance)> = None;
    for inst in &run.instances {
        for root in &inst.roots {
            let root_s = root.to_string_lossy();
            if rel_under(&root_s, path).is_none() {
                continue;
            }
            let better = match best {
                Some((n, _)) => root_s.len() > n,
                None => true,
            };
            if better {
                best = Some((root_s.len(), inst));
            }
        }
    }
    best.map(|(_, i)| i)
}

#[cfg(test)]
use crate::lang_pathmap::swap_path_fields;
use crate::lang_pathmap::{find_root, swap_path_fields_multi};
pub use crate::lang_pathmap::{rel_under, swap_prefix, swap_prefix_multi, PathPair};

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// 进度只认原文里真的有的数字。jdt.ls 0.57 实测发的是
    /// `"66% Starting Java Language Server - Refreshing '/bench'."`，所以 `NN%` 是主路。
    #[test]
    fn 进度只从原文里的数字取() {
        assert_eq!(parse_progress("0% Starting Java Language Server"), Some(0));
        assert_eq!(
            parse_progress("66% Starting Java Language Server - Refreshing '/bench'."),
            Some(66)
        );
        assert_eq!(parse_progress("100% Starting"), Some(100));
        // 分数式：jdt.ls 换版本后可能改成这种写法，两种都认
        assert_eq!(parse_progress("3/7 Importing projects"), Some(42));
        // 没有数字就是不编：宁可 UI 只显示「正在建立索引…」
        assert_eq!(parse_progress("ServiceReady"), None);
        assert_eq!(parse_progress(""), None);
        // 超过 100 的脏值要夹住，不能让进度条溢出
        assert_eq!(parse_progress("120% weird"), Some(100));
    }

    /// 阶段文案的判据是「先看 Refreshing」：jdt.ls 建索引时那句话里
    /// 也含 `Starting`，先判 Starting 会把索引说成「启动服务」。
    #[test]
    fn 阶段文案先认_refreshing_再认_starting() {
        assert_eq!(
            stage_of(
                "66% Starting Java Language Server - Refreshing '/bench'.",
                "Starting"
            ),
            "建立索引"
        );
        assert_eq!(
            stage_of("20% Starting Java Language Server", "Starting"),
            "启动服务"
        );
        // ServiceReady 不值得单独成句：状态已经变 ready 了
        assert_eq!(stage_of("ServiceReady", "ServiceReady"), "");
        // 完全不认识的原文：给空串，让前端退回通用文案
        assert_eq!(stage_of("Something else", "Message"), "");
    }

    #[test]
    fn rel_under_ignores_case_and_separator_style() {
        let base = r"C:\work\aier\newar\gl";
        assert_eq!(
            rel_under(base, r"C:\work\aier\newar\gl\src\A.java").as_deref(),
            Some(r"src\A.java")
        );
        // 盘符、目录大小写不同，正斜杠混用，都算同一个模块
        assert_eq!(
            rel_under(base, "c:/Work/AIER/Newar/GL/src/A.java").as_deref(),
            Some(r"src\A.java")
        );
        // 带扩展长度前缀、base 带尾部斜杠
        assert_eq!(
            rel_under(
                r"C:\work\aier\newar\gl\",
                r"\\?\C:\work\aier\newar\gl\x\B.java"
            )
            .as_deref(),
            Some(r"x\B.java")
        );
        // 同名前缀的另一个模块、模块目录本身、完全无关的路径，都不算
        assert_eq!(rel_under(base, r"C:\work\aier\newar\gl2\src\A.java"), None);
        assert_eq!(rel_under(base, r"C:\work\aier\newar\gl"), None);
        assert_eq!(rel_under(base, r"D:\other\A.java"), None);
        // 非 ASCII 路径不会在字符边界上切坏
        assert_eq!(
            rel_under(r"C:\工作", r"C:\工作\a.java").as_deref(),
            Some("a.java")
        );
        assert_eq!(rel_under(r"C:\工作", r"C:\工"), None);
    }

    /// 相对部分会被拼到影子目录上，`..` 必须在这里就被拒——否则前端给一个
    /// `<模块>\..\..\x.java` 就能让映射出的影子 URI 越过影子根。
    #[test]
    fn rel_under_rejects_parent_segments() {
        let base = r"C:\work\aier\newar\gl";
        assert_eq!(
            rel_under(base, r"C:\work\aier\newar\gl\..\..\evil.java"),
            None
        );
        assert_eq!(
            rel_under(base, r"C:\work\aier\newar\gl\src\..\A.java"),
            None
        );
        assert_eq!(rel_under(base, "C:/work/aier/newar/gl/src/../../x"), None);
        assert_eq!(rel_under(base, r"C:\work\aier\newar\gl\.\A.java"), None);
        // 文件名里带两个点不是父目录段，不能误杀
        assert_eq!(
            rel_under(base, r"C:\work\aier\newar\gl\src\Foo..java").as_deref(),
            Some(r"src\Foo..java")
        );
    }

    #[test]
    fn xmx_range_is_enforced_at_both_ends() {
        assert_eq!(validate_xmx(1024), Ok(1024));
        assert_eq!(validate_xmx(XMX_MIN_MB), Ok(XMX_MIN_MB));
        assert_eq!(validate_xmx(XMX_MAX_MB), Ok(XMX_MAX_MB));
        assert!(validate_xmx(XMX_MIN_MB - 1).is_err());
        assert!(validate_xmx(XMX_MAX_MB + 1).is_err());
        assert!(validate_xmx(0).is_err());
    }

    #[test]
    fn swap_prefix_only_touches_string_heads() {
        let v = json!({
            "uri": "file:///C:/ws/gl/A.java",
            "list": [{ "targetUri": "file:///C:/ws/gl/B.java" }, "jdt://contents/x"],
            // 正文里出现同样文字，不在开头，不能被替换
            "text": "路径是 file:///C:/ws/gl/A.java 这个",
            "n": 3
        });
        let out = swap_prefix(&v, "file:///C:/ws/gl", "file:///D:/shadow/gl");
        assert_eq!(out["uri"], "file:///D:/shadow/gl/A.java");
        assert_eq!(out["list"][0]["targetUri"], "file:///D:/shadow/gl/B.java");
        assert_eq!(out["list"][1], "jdt://contents/x");
        assert_eq!(out["text"], "路径是 file:///C:/ws/gl/A.java 这个");
        assert_eq!(out["n"], 3);
        // 同名前缀的另一个模块不能被误换
        let other = json!({ "uri": "file:///C:/ws/gl2/A.java" });
        assert_eq!(
            swap_prefix(&other, "file:///C:/ws/gl", "file:///D:/s/gl"),
            other
        );
    }

    /// 影子目录 → 真实路径的映射（DAP `Source.path`）。
    ///
    /// 路径字面量随平台走：`rel_under` 只做字符串替换，拼回目标目录时才用**本平台**分隔符，
    /// 所以 Windows 得到 `D:\ws\gl\src\A.java`，unix 得到 `/ws/gl/src/A.java`。
    /// 早先这里写死 Windows 字面量，一上 macOS CI 两个 assert 全红。
    #[test]
    fn swap_path_fields_maps_stack_frame_sources_back_to_real() {
        let (shadow, real, outside) = if cfg!(windows) {
            (r"C:\data\shadow\gl", r"D:\ws\gl", r"E:\other\C.java")
        } else {
            ("/data/shadow/gl", "/ws/gl", "/other/C.java")
        };
        let under = |base: &str, rest: &str| {
            let sep = std::path::MAIN_SEPARATOR_STR;
            format!("{base}{sep}{}", rest.replace('/', sep))
        };
        let v = json!({
            "stackFrames": [
                { "id": 1, "name": "A.run", "source": { "path": under(shadow, "src/private/A.java") } },
                // 正斜杠写法（两个平台上都是分隔符）也要换
                { "id": 2, "source": { "path": format!("{shadow}/src/B.java") } },
                // 不在影子里（平台类、无源码帧）原样保留
                { "id": 3, "source": { "path": outside } },
                { "id": 4, "name": under(shadow, "src/D.java") }
            ]
        });
        let out = swap_path_fields(&v, Path::new(shadow), Path::new(real));
        assert_eq!(
            out["stackFrames"][0]["source"]["path"],
            under(real, "src/private/A.java")
        );
        assert_eq!(
            out["stackFrames"][1]["source"]["path"],
            under(real, "src/B.java")
        );
        assert_eq!(out["stackFrames"][2]["source"]["path"], outside);
        // 只换 path 键，别的字段里碰巧是影子路径的文字不动
        assert_eq!(out["stackFrames"][3]["name"], under(shadow, "src/D.java"));
    }

    /// Windows 路径不区分大小写：前端填的工作区根与 canonicalize 后的大小写不同，
    /// 也得认成同一个目录（否则整个模块的补全静默失效，见 `rel_under`）。
    #[cfg(windows)]
    #[test]
    fn swap_path_fields_matches_case_insensitively() {
        let v = json!({ "path": r"c:/DATA/shadow/GL\src\B.java" });
        let out = swap_path_fields(&v, Path::new(r"C:\data\shadow\gl"), Path::new(r"D:\ws\gl"));
        assert_eq!(out["path"], r"D:\ws\gl\src\B.java");
    }

    #[test]
    fn swap_path_fields_ignores_sibling_dir_and_parent_segments() {
        let shadow = Path::new(r"C:\data\shadow\gl");
        let real = Path::new(r"D:\ws\gl");
        let v = json!({ "a": { "path": r"C:\data\shadow\gl2\x.java" },
                        "b": { "path": r"C:\data\shadow\gl\..\..\evil.java" } });
        let out = swap_path_fields(&v, shadow, real);
        assert_eq!(out, v);
    }

    /// `WorkspaceEdit.changes` 的键就是文件 URI：值换了、键没换，前端按真实路径
    /// 找 model 会全部落空（重命名的预览也会列出影子目录）。
    #[test]
    fn swap_prefix_rewrites_uri_keys() {
        let v = json!({
            "changes": {
                "file:///C:/ws/gl/A.java": [],
                "file:///C:/ws/gl2/B.java": [],
                "jdt://contents/x.jar/A.class": []
            }
        });
        let out = swap_prefix(&v, "file:///C:/ws/gl", "file:///D:/s/gl");
        let keys: Vec<&str> = out["changes"]
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert!(keys.contains(&"file:///D:/s/gl/A.java"), "{keys:?}");
        // 同名前缀的另一个模块、以及不是 file 协议的键都原样保留
        assert!(keys.contains(&"file:///C:/ws/gl2/B.java"), "{keys:?}");
        assert!(keys.contains(&"jdt://contents/x.jar/A.class"), "{keys:?}");
    }

    #[test]
    fn swap_prefix_roundtrips_with_chinese_paths() {
        let real = path_to_uri(r"C:\work\aier\newar\总账 gl");
        let shadow = path_to_uri(r"D:\data\shadow\总账 gl");
        let v = json!({ "uri": format!("{real}/src/Step4View.java") });
        let there = swap_prefix(&v, &real, &shadow);
        assert!(there["uri"].as_str().unwrap().starts_with(&shadow));
        assert_eq!(swap_prefix(&there, &shadow, &real), v);
    }

    /// flat 形态：多个模块各自一条前缀，全部要能双向映射，且不串台。
    #[test]
    fn swap_prefix_multi_maps_every_module() {
        let mods = ["gl", "gl2", "ic", "ic-extra", "ar"];
        let pairs: Vec<PathPair> = mods
            .iter()
            .map(|m| PathPair {
                real: format!("file:///C:/ws/{m}"),
                shadow: format!("file:///D:/s/{m}"),
            })
            .collect();
        for m in mods {
            let real = json!({ "uri": format!("file:///C:/ws/{m}/src/A.java") });
            let to_shadow = swap_prefix_multi(&real, &pairs, true);
            assert_eq!(
                to_shadow["uri"],
                format!("file:///D:/s/{m}/src/A.java"),
                "{m} 去程"
            );
            assert_eq!(
                swap_prefix_multi(&to_shadow, &pairs, false),
                real,
                "{m} 回程"
            );
        }
    }

    /// 前缀存在包含关系时必须取最长的那条。
    ///
    /// 布局刻意让两条给出**不同**结果，否则测不出优先级：
    /// 短前缀 → `D:/s/gl/src/A.java`，长前缀 → `E:/gl-shadow/src/A.java`。
    #[test]
    fn swap_prefix_multi_prefers_longest_prefix() {
        let pairs = vec![
            PathPair {
                real: "file:///C:/ws".into(),
                shadow: "file:///D:/s".into(),
            },
            PathPair {
                real: "file:///C:/ws/gl".into(),
                shadow: "file:///E:/gl-shadow".into(),
            },
        ];
        let v = json!({ "uri": "file:///C:/ws/gl/src/A.java" });
        let out = swap_prefix_multi(&v, &pairs, true);
        assert_eq!(out["uri"], "file:///E:/gl-shadow/src/A.java");
    }

    /// `gl` 不能吃掉 `gl2` —— 前缀之后必须是 `/` 或结束。
    #[test]
    fn swap_prefix_multi_does_not_confuse_sibling_prefixes() {
        let pairs = vec![PathPair {
            real: "file:///C:/ws/gl".into(),
            shadow: "file:///D:/s/gl".into(),
        }];
        let sibling = json!({ "uri": "file:///C:/ws/gl2/A.java" });
        assert_eq!(swap_prefix_multi(&sibling, &pairs, true), sibling);
    }

    /// `find_root` 是 `shadow_uri_of` 与 DAP 路径映射的共同底座。
    #[test]
    fn find_root_picks_longest_and_rejects_outsiders() {
        let roots = vec![
            (PathBuf::from("D:/ws"), PathBuf::from("D:/s")),
            (PathBuf::from("D:/ws/gl"), PathBuf::from("E:/gl-shadow")),
        ];
        let (shadow, rel) = find_root(&roots, "D:/ws/gl/src/A.java", false).expect("应命中长前缀");
        assert_eq!(shadow, &PathBuf::from("E:/gl-shadow"));
        assert_eq!(rel, "src\\A.java");
        let (real, _) =
            find_root(&roots, "E:/gl-shadow/src/A.java", true).expect("影子侧应命中最长");
        assert_eq!(real, &PathBuf::from("D:/ws/gl"));
        assert!(find_root(&roots, "F:/other/A.java", false).is_none());
    }

    // ---- v2 B8：多实例表 ----

    fn inst(root: &str, state: &str, module: &str) -> LangInstance {
        let mut i = LangInstance::placeholder(PathBuf::from(root), module.to_string());
        i.status.state = state.to_string();
        i
    }

    /// 焦点 = 最近使用的实例（表尾）；touch 把它挪到表尾。
    #[test]
    fn 实例表_焦点是最近使用的_touch_挪到表尾() {
        let mut run = LangRun::default();
        run.instances.push(inst("D:/ws/a", "ready", "gl"));
        run.instances.push(inst("D:/ws/b", "ready", "gl"));
        run.sync_focus();
        assert_eq!(run.focus().unwrap().root, PathBuf::from("D:/ws/b"));
        assert_eq!(run.status.root.as_deref(), Some("D:/ws/b"));
        // 复用 a：它变成焦点
        run.touch(Path::new("D:/ws/a"));
        assert_eq!(run.focus().unwrap().root, PathBuf::from("D:/ws/a"));
        run.sync_focus();
        assert_eq!(run.status.root.as_deref(), Some("D:/ws/a"));
        // 空表：镜像是 stopped
        let empty = LangRun::default();
        assert_eq!(empty.status.state, "stopped");
        assert!(empty.focus().is_none());
    }

    /// 请求按文件归属路由：最长匹配 + 大小写不敏感；表外路径 None。
    #[test]
    fn 路由按归属根最长匹配_大小写不敏感() {
        let mut run = LangRun::default();
        // 嵌套工程：main 与 main/pminv 各一个实例（B7 同款布局）
        run.instances.push(inst("D:/ws/main", "ready", "gl"));
        run.instances.push(inst("D:/ws/main/pminv", "ready", "pu"));
        let hit = instance_for_path(&run, "d:/WS/Main/PMINV/pu/A.java").expect("嵌套归更具体的根");
        assert_eq!(hit.root, PathBuf::from("D:/ws/main/pminv"));
        let own = instance_for_path(&run, r"D:\ws\main\gl\A.java").expect("main 自己的文件");
        assert_eq!(own.root, PathBuf::from("D:/ws/main"));
        // 不属于任何实例：None（调用方报「未运行」）
        assert!(instance_for_path(&run, "E:/other/A.java").is_none());
        // verbatim 前缀（resolve_safe_path 的返回值形态）也要认
        assert!(instance_for_path(&run, r"\\?\D:\ws\main\gl\A.java").is_some());
        // `..` 不能越过根（rel_under 的边界在这里同样生效）
        assert!(instance_for_path(&run, r"D:\ws\main\..\evil.java").is_none());
    }

    /// 淘汰偏好：在途启动的实例不能先被杀（它马上就要好）。
    #[test]
    fn 淘汰偏好不动在途启动的实例() {
        assert!(inst("D:/a", "ready", "gl").evictable());
        assert!(inst("D:/a", "indexing", "gl").evictable());
        assert!(inst("D:/a", "error", "gl").evictable());
        assert!(!inst("D:/a", "starting", "gl").evictable());
        // alive 覆盖三个在跑态，不含 error/stopped
        assert!(inst("D:/a", "starting", "gl").alive());
        assert!(inst("D:/a", "ready", "gl").alive());
        assert!(!inst("D:/a", "error", "gl").alive());
        assert!(!inst("D:/a", "stopped", "gl").alive());
    }

    /// claim 令牌：占位实例自带的 root 字段让状态带上归属，
    /// 前端按 root 就能把状态栏 chip 对到工程上。
    #[test]
    fn 占位实例带归属根与模块() {
        let p = LangInstance::placeholder(PathBuf::from("D:/ws/main/pminv"), "pu".into());
        assert_eq!(p.status.state, "starting");
        assert_eq!(p.status.root.as_deref(), Some("D:/ws/main/pminv"));
        assert_eq!(p.status.module.as_deref(), Some("pu"));
        assert_eq!(p.module, "pu");
        assert!(p.session.is_none());
        assert!(p.alive());
    }

    /// 一个实例覆盖多个工程根（v3 单实例多工程）：按兄弟根查实例必须命中同一个，
    /// 否则「打开 pm 里的文件」会被判成「没有实例」，白拉一个新进程。
    #[test]
    fn 单实例覆盖兄弟工程_查询与路由都命中同一个实例() {
        let mut run = LangRun::default();
        let mut i = inst("C:/ws/newar", "ready", "gl");
        i.roots.push(PathBuf::from("C:/ws/pm"));
        run.instances.push(i);
        run.sync_focus();

        assert!(run.instance(Path::new("C:/ws/pm")).is_some());
        let by_file = instance_for_path(&run, "C:/ws/pm/src/pm/A.java").expect("应命中");
        assert_eq!(by_file.root, PathBuf::from("C:/ws/newar"));
        // 覆盖范围外的路径仍然 None：前端据此判定「这个工程还没起」
        assert!(instance_for_path(&run, "C:/other/A.java").is_none());
        // touch 兄弟根不会凭空造出第二个实例
        run.touch(Path::new("C:/ws/pm"));
        assert_eq!(run.instances.len(), 1);
    }

    /// 焦点实例必须"认"已并入的兄弟根 —— `set_instance_status` 判「要不要推
    /// `lang-status` 事件」靠的就是 `focus().covers(root)`。
    ///
    /// 🔴 这里曾经写成 `focus().root == root`（身份根）。并入的工程永远不等于身份根，
    /// 于是并入之后的每一次状态更新都被判成「不是焦点」⇒ 不推事件，状态栏停在旧工程上。
    #[test]
    fn 兄弟根并入后状态事件仍然算焦点() {
        let mut run = LangRun::default();
        let mut i = inst("C:/ws/newar", "ready", "gl");
        i.roots.push(PathBuf::from("C:/ws/aierhh"));
        run.instances.push(i);
        run.sync_focus();

        // 并入的根：`root` 不等，但 `covers` 必须为真
        let grown = Path::new("C:/ws/aierhh");
        assert!(run.focus().is_some_and(|f| f.covers(grown)));
        assert_ne!(
            run.focus().map(|f| f.root.clone()),
            Some(grown.to_path_buf())
        );
        // 身份根本身也要覆盖
        assert!(run
            .focus()
            .is_some_and(|f| f.covers(Path::new("C:/ws/newar"))));
        // 没并入的根不算
        assert!(!run.focus().is_some_and(|f| f.covers(Path::new("C:/ws/pm"))));
    }

    /// 覆盖根**最长匹配**：嵌套的工程根归更具体的那个（与编译同一口径）。
    #[test]
    fn 覆盖根最长匹配_嵌套工程归更具体的根() {
        let mut run = LangRun::default();
        run.instances.push(inst("C:/ws/outer", "ready", "gl"));
        run.instances.push(inst("C:/ws/outer/inner", "ready", "gl"));
        let hit = instance_for_path(&run, "C:/ws/outer/inner/src/a/A.java").expect("应命中");
        assert_eq!(hit.root, PathBuf::from("C:/ws/outer/inner"));
    }

    /// 映射表可以被追加（运行期并工程），且同一真实目录重复追加只留一条。
    #[test]
    fn 映射表按真实目录去重() {
        let mut m = RootMap::from_roots(vec![(
            PathBuf::from("C:/ws/a/gl"),
            PathBuf::from("C:/sh/a/gl"),
        )]);
        m.extend(&[(PathBuf::from("C:/ws/a/gl"), PathBuf::from("C:/sh/a/gl"))]);
        assert_eq!(m.roots().len(), 1);
        m.extend(&[(PathBuf::from("C:/ws/b/pm"), PathBuf::from("C:/sh/b/pm"))]);
        assert_eq!(m.pairs().len(), 2);
        // URI 前缀对按新表派生：并进来的工程也能双向翻译
        assert_eq!(m.pairs()[1].real, "file:///C:/ws/b/pm");
    }
}
