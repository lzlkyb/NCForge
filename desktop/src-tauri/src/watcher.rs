//! 工作区文件监听：外部改动（SVN 更新、Eclipse 保存、脚本生成文件）之后，
//! 通知前端把文件树里**已读过的目录**重新读一遍。
//!
//! 噪音控制三层：
//! 1. 目录级：`.svn` / `.git` 这类元数据目录整棵不看——NC 工作副本里 `.svn`
//!    的写入量比业务代码大一个数量级；
//! 2. 事件级：只认「增 / 删 / 改名」，不认内容与属性变更——文件树只关心目录里
//!    有哪几项，编译一次改几千个 `.class` 的内容，跟着刷新是白烧 IO；
//! 3. 时间级：DEBOUNCE 内的改动合成一批，一次发去重后的父目录集合；持续不断的事件
//!    最多合并 MAX_WAIT，不会因为「一直有新事件」而一直不发。
//!
//! 前两层在 OS 回调里就做掉，再入有界队列（EVENT_QUEUE）：编译 / SVN 更新 / 解压
//! 这类事件风暴不会无限排队吃内存；队列满了就丢事件、记一笔，下一批改成全量重读。
//!
//! 过滤 / 归类的纯规则在 [`watcher_rules`](crate::watcher_rules)，合并在本文件；
//! [`WorkspaceWatcher`] 是唯一摸 OS 的地方，
//! 命令层只负责在切工作区时换一份监听（见 `workspace_cmds::restart_watcher`）。
//!
//! 同一批事件还顺手喂给 `svn_status_cache`：版本控制页的增量刷新靠「哪个模块脏了」
//! 决定要不要重扫，而这里已经在逐条看工作区的每个变化，再开一条 notify 监听纯属浪费。
//!
//! 前端契约：事件名 `fs-changed`，载荷
//! `{ "dirs": ["<绝对路径>", …], "rescan": false }`，路径形如 `set_workspace`
//! 的返回值（不带 `\\?\` 前缀）。`rescan` 为真时前端应把所有已读目录重读一遍
//! （平台报了「事件可能丢失」）。

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::Arc;
use std::time::{Duration, Instant};

use notify::{RecursiveMode, Watcher};

use crate::security::path::display_path;
use crate::watcher_rules::{
    is_ignored, is_java_change, is_java_path, is_library_path, is_review_change, is_review_path,
    is_svn_watchable, needs_tree_refresh, owning_root, svn_relevant, worth_queueing,
};

/// 合并窗口：盖得住一次 SVN 更新 / 一次批量生成，又不至于让用户觉得「改完半天没反应」。
const DEBOUNCE: Duration = Duration::from_millis(350);

/// 单批最多带多少个目录：前端对每个目录各读一次盘，解压大压缩包这类场景
/// 不能把 IPC 与 `list_dir` 堆满界面。
const MAX_DIRS: usize = 64;

/// 待发目录上限：到顶改为全量重读，不再继续积累路径。
const MAX_PENDING: usize = 256;

/// 一批最多带多少个外部改动的 `.java`：再多就让前端按「全工作区」处理。
const MAX_JAVA: usize = 64;

/// 一批最多记多少个「SVN 可能要重扫」的路径。
///
/// 溢出**不丢正确性**：一溢出就把这一轮标成「脏集合不完整」，增量刷新自动退回全量。
/// 只是别让它无限涨——一次 `svn update` 能产生几万个事件。
const MAX_SVN: usize = 256;

/// 一批最多带多少个「可审查」的外部改动文件。与前端 `EXTERNAL_BATCH_LIMIT` 对齐：
/// 再多就让前端只提示、不逐个处理。
const MAX_REVIEW: usize = 64;

/// 一批最多攒多久：持续写入时每来一个事件都会重置 DEBOUNCE，没有这个上限
/// 编译期间目录变化可能几十秒都送不到前端。
const MAX_WAIT: Duration = Duration::from_millis(1000);

/// OS 回调 → 合并线程之间的有界队列长度（已过滤后的事件）。
const EVENT_QUEUE: usize = 4096;

/// 合并状态机（纯逻辑，时间由调用方传入，便于单测）。
struct Batcher {
    /// 主工程根（工作区根）。除 SVN 外的通道都只认它：文件树、编译脏集、
    /// 内容包、jdt.ls 通知全是工作区根口径的（多工程的编译归属是批次 C 的事）。
    root: PathBuf,
    /// 所有被监听的工程根（主根 + 链接工程）。**只用于 SVN 脏标记的归属**：
    /// 链接工程的改动要记在自己的账上（见 `flush`）。
    roots: Vec<PathBuf>,
    pending: BTreeSet<PathBuf>,
    rescan: bool,
    /// 外部改动的 `.java`（绝对路径，已去重）
    java: BTreeSet<PathBuf>,
    /// `.java` 太多，下一批让前端按全工作区处理
    java_overflow: bool,
    /// 外部改动的可审查文本文件（`.java` / `.xml` / `.sql` / `.js` …，已去重）
    review: BTreeSet<PathBuf>,
    /// 可审查文件太多：下一批让前端只提示、不逐个进时间线
    review_overflow: bool,
    /// SVN 可能要重扫的路径（比 `review` 宽：任何 SVN 会判 modified 的文件都算）。
    svn: BTreeSet<PathBuf>,
    /// SVN 路径太多：本轮脏集合不完整，增量刷新退回全量
    svn_overflow: bool,
    /// 这一批里有「会出现在文件清单里」的文件被增 / 删 / 改名（编译写 `.class` 不算）
    files_changed: bool,
    /// 这一批里有库来源（jar / class / 文本条目 / `.classpath`）变化：库文件目录要失效。
    library: bool,
    /// 这一批第一个事件到达的时间；空批为 None。
    since: Option<Instant>,
}

impl Batcher {
    /// `root` = 主工程根；`roots` = 所有被监听的根（含主根，SVN 归属用）。
    fn new(root: PathBuf, roots: Vec<PathBuf>) -> Self {
        Self {
            root,
            roots,
            pending: BTreeSet::new(),
            rescan: false,
            java: BTreeSet::new(),
            java_overflow: false,
            review: BTreeSet::new(),
            review_overflow: false,
            svn: BTreeSet::new(),
            svn_overflow: false,
            files_changed: false,
            library: false,
            since: None,
        }
    }

    fn add(&mut self, root: &Path, ev: &notify::Event, now: Instant) {
        self.rescan |= ev.need_rescan();
        if !self.rescan && needs_tree_refresh(&ev.kind) {
            affected_dirs(root, &ev.paths, &mut self.pending);
            self.rescan |= self.pending.len() >= MAX_PENDING;
        }
        if needs_tree_refresh(&ev.kind)
            && ev
                .paths
                .iter()
                .any(|p| p.starts_with(root) && !is_ignored(p) && crate::search::is_listed_path(p))
        {
            self.files_changed = true;
        }
        if is_java_change(&ev.kind) {
            for p in &ev.paths {
                // 已在批次里的文件再收到一次事件（编辑器分块写、java 与 review 两条通道
                // 同时命中）不算新增：不先跳过的话，集合正好满 64 时任何重复事件都会
                // 把 java_overflow 置真，前端因此提示「改动太多，只处理一部分」。
                if p.starts_with(root) && is_java_path(p) && !self.java.contains(p) {
                    if self.java.len() < MAX_JAVA {
                        self.java.insert(p.clone());
                    } else {
                        self.java_overflow = true;
                    }
                }
            }
        }
        if is_java_change(&ev.kind)
            && ev
                .paths
                .iter()
                .any(|p| p.starts_with(root) && is_library_path(p))
        {
            self.library = true;
        }
        if is_review_change(&ev.kind) {
            for p in &ev.paths {
                if p.starts_with(root) && is_review_path(p) && !self.review.contains(p) {
                    if self.review.len() < MAX_REVIEW {
                        self.review.insert(p.clone());
                    } else {
                        self.review_overflow = true;
                    }
                }
            }
        }
        if is_svn_watchable(&ev.kind) {
            for p in &ev.paths {
                // 归属根（最长匹配）：链接工程的路径也要进脏集。记到主根账上会让
                // 主根的缓存多出不属于它的模块，而链接工程自己永远不脏。
                if let Some(owner) = owning_root(&self.roots, p) {
                    if svn_relevant(p, owner) && !self.svn.contains(p) {
                        if self.svn.len() < MAX_SVN {
                            self.svn.insert(p.clone());
                        } else {
                            self.svn_overflow = true;
                        }
                    }
                }
            }
        }
        if self.since.is_none()
            && (self.rescan
                || !self.pending.is_empty()
                || !self.java.is_empty()
                || !self.review.is_empty()
                || !self.svn.is_empty()
                || self.library)
        {
            self.since = Some(now);
        }
    }

    /// 队列溢出丢了事件：下一批让前端整体重读。
    fn mark_lost(&mut self, now: Instant) {
        self.rescan = true;
        self.since.get_or_insert(now);
    }

    /// 重扫 / 源码改动都要尽快送：持续队列溢出不能退化成逐事件触发整棵树重读。
    /// 可审查文件的内容变更同样走急件通道——用户刚保存完就想在时间线里看见。
    fn due(&self, now: Instant) -> bool {
        let urgent = self.rescan || !self.java.is_empty() || !self.review.is_empty();
        self.since
            .is_some_and(|t| now.duration_since(t) >= if urgent { DEBOUNCE } else { MAX_WAIT })
    }

    /// 只有待发送的批次需要计时，空闲时由文件事件或通道关闭唤醒。
    fn wait(&self, now: Instant) -> Option<Duration> {
        let urgent = self.rescan || !self.java.is_empty() || !self.review.is_empty();
        self.since.map(|t| {
            DEBOUNCE.min(
                (if urgent { DEBOUNCE } else { MAX_WAIT }).saturating_sub(now.duration_since(t)),
            )
        })
    }

    fn flush(&mut self, emit: &Arc<dyn Fn(WatchBatch) + Send + Sync>) {
        // SVN 脏标记先落地：它跟下面那几个通道是两回事，空批（只有 .txt 内容变了）
        // 也必须记下来，否则增量刷新会认为这个模块没变。
        if !self.svn.is_empty() || self.svn_overflow || self.rescan {
            let lost = self.svn_overflow || self.rescan;
            // 按归属根分组记脏（最长匹配）：`mark_dirty` 自己按根分账，
            // 传错根 = 脏标记记进了别人的缓存，那个根永远等不到自己的增量。
            let mut by_root: BTreeMap<&Path, Vec<PathBuf>> = BTreeMap::new();
            for p in &self.svn {
                let owner = owning_root(&self.roots, p).unwrap_or(self.root.as_path());
                by_root.entry(owner).or_default().push(p.clone());
            }
            for (owner, paths) in &by_root {
                crate::svn_status_cache::mark_dirty(owner, paths, lost);
            }
            // 脏集合不完整（队列溢出 / 平台报可能丢失）时，**每个**根的「没脏」
            // 结论都不成立——不知道丢的是哪个根的事件，只能全部退回全量。
            if lost {
                for r in &self.roots {
                    crate::svn_status_cache::mark_dirty(r, &[], true);
                }
            }
            self.svn.clear();
            self.svn_overflow = false;
        }
        // 源码变了：小脏集喂精确路径走增量 patch（只 stat/parse 改动文件）；溢出/rescan
        // 才置全量标记。索引全量构建要遍历整棵树（慢盘十几秒），不能跟着查询同步做。
        if !self.java.is_empty() || self.java_overflow || self.rescan {
            let java: Vec<PathBuf> = self.java.iter().cloned().collect();
            crate::workspace_types::mark_dirty_paths(&java, self.java_overflow || self.rescan);
            // 装配诊断的「类是否存在」按源码类名集判：java 变了集合作废。
            crate::commands::invalidate_upm_classes();
        }
        // 编译脏集：decide 据此只 stat 脏文件而非全模块扫描。溢出 / rescan 抬高 epoch
        // 作废所有模块基线（即便本批没有 java，rescan 也要作废——事件可能丢了）。
        if !self.java.is_empty() || self.java_overflow || self.rescan {
            let java: Vec<PathBuf> = self.java.iter().cloned().collect();
            crate::compile_dirty::mark(&self.root, &java, self.java_overflow, self.rescan);
        }
        // 搜索内容包也要跟着变：它收录的不止 .java（xml/js/配置都算），所以看 pending 全集。
        // mark_dirty 只置个标志，真正的增量重建由 content_pack 的后台线程在静默 1.5s 后做。
        if !self.pending.is_empty() || self.rescan {
            crate::content_pack::mark_dirty();
        }
        // 内容包按文件正文做索引：外部改了什么文本文件，它的内容就该重扫一遍。
        // （以前只认目录集变化，AI 改 .xml 之后搜索到的还是旧正文。）
        if !self.review.is_empty() || self.review_overflow {
            crate::content_pack::mark_dirty();
        }
        // 「转到文件」的清单：文件集变了（或事件丢了）就作废，下一次取清单真扫。
        // 以前只有文件树里自己新建 / 删除才会失效，SVN 更新 / 外部工具生成的文件进不了清单。
        let files_changed = self.files_changed || self.rescan;
        if files_changed {
            crate::search::mark_list_dirty();
        }
        self.files_changed = false;
        // 库文件目录改事件驱动：来源变了才失效，重建推迟到下次搜索（旧目录先返回）。
        // rescan 说明事件可能丢了，同样失效；NC home 侧变化由兜底 TTL 负责。
        if self.library || self.rescan {
            crate::commands::invalidate_library();
            crate::commands::invalidate_bmf_index();
        }
        self.library = false;
        self.since = None;
        flush(
            &mut self.pending,
            &mut self.rescan,
            &mut self.java,
            &mut self.java_overflow,
            &mut self.review,
            &mut self.review_overflow,
            files_changed,
            emit,
        );
    }
}

/// 把这次事件涉及的「受影响的父目录」收进 `out`。
///
/// 只看父目录：新增/删除/改名改变的是**某个目录的列表**；文件内容变化不影响列表，
/// 而 `needs_tree_refresh` 已经把内容事件挡掉了。
pub fn affected_dirs(root: &Path, paths: &[PathBuf], out: &mut BTreeSet<PathBuf>) {
    for p in paths {
        if is_ignored(p) || !p.starts_with(root) {
            continue;
        }
        if let Some(parent) = p.parent() {
            if parent.starts_with(root) {
                out.insert(parent.to_path_buf());
            }
        }
    }
}

/// 一批目录 → 给前端的字符串。上限 `MAX_DIRS`；`BTreeSet` 已去重且有序。
pub fn dirs_payload(dirs: &BTreeSet<PathBuf>) -> Vec<String> {
    dirs.iter()
        .take(MAX_DIRS)
        .map(|d| display_path(d))
        .collect()
}

/// 推给前端的一批结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WatchBatch {
    /// 需要重新列目录的父目录（形如 `set_workspace` 的返回值）。
    pub dirs: Vec<String>,
    /// 平台报告事件可能丢失（缓冲区溢出 / 改动太快）：前端应把**所有**已读目录重读一遍。
    pub rescan: bool,
    /// 外部改动的 `.java`（绝对路径）。前端据此触发一次自动编译；
    /// 与 `dirs` 分开：树刷新和「源码变了」是两件事，不能互相冒充。
    pub java: Vec<String>,
    /// 改动的 `.java` 太多：前端应按「全工作区」处理，不要逐个文件编。
    pub java_overflow: bool,
    /// 外部改动的可审查文本文件（`.java` / `.xml` / `.sql` / `.js` / 配置 …）。
    /// 前端据此刷新已打开的标签、审查时间线、改动色条、已审角标；
    /// 与 `java` 分开：编译只认 `.java`，审查要认所有文本文件。
    pub review: Vec<String>,
    /// 可审查文件太多：前端只提示，不逐个进时间线（如 `git checkout` 一个分支）。
    pub review_overflow: bool,
    /// 文件集变了（会出现在「转到文件」清单里的文件被增 / 删 / 改名，或事件丢失）：
    /// 前端应让文件名索引失效并后台重取。编译写出的 `.class` 不算。
    pub files_changed: bool,
}

/// 一个工作区的文件监听。拿到即活，`Drop` 即停（换工作区 / 退出应用）。
pub struct WorkspaceWatcher {
    /// OS 监听句柄。字段不可省：`Drop` 它才会停掉底层监听。
    _watcher: notify::RecommendedWatcher,
    stop: Arc<AtomicBool>,
}

impl WorkspaceWatcher {
    /// 监听主工程根与所有链接工程根（v2 多工程）；`emit` 在后台线程里被调用，
    /// 参数是一批去重后的父目录。
    ///
    /// 主根监听失败是致命的（旧行为：返回 Err，调用方记日志后没有自动刷新）；
    /// 链接工程失败只记日志——目录可能还没建起来，为它放弃整个监听不合理。
    /// 链接工程与主根嵌套时事件会来两遍，各通道都是集合，天然去重。
    pub fn start(
        primary: PathBuf,
        extra_roots: Vec<PathBuf>,
        emit: Arc<dyn Fn(WatchBatch) + Send + Sync>,
    ) -> Result<Self, String> {
        // 去重（主根第一）；roots_of 已去重，这里防的是调用方传重
        let mut roots: Vec<PathBuf> = Vec::new();
        for r in std::iter::once(primary.clone()).chain(extra_roots) {
            if !roots.contains(&r) {
                roots.push(r);
            }
        }
        let (tx, rx) = mpsc::sync_channel::<notify::Event>(EVENT_QUEUE);
        // 队列满时丢掉的事件不能当没发生：记下来，合并线程据此改成全量重读
        let lost = Arc::new(AtomicBool::new(false));
        let lost_cb = Arc::clone(&lost);
        let filter_roots = roots.clone();
        let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            match res {
                // 先过滤再入队：内容变更（编译写 .class）与 .svn 写入占事件的绝大多数
                Ok(ev) if worth_queueing(&ev, &filter_roots) => match tx.try_send(ev) {
                    Ok(()) => {}
                    Err(mpsc::TrySendError::Full(ev)) => {
                        lost_cb.store(true, Ordering::Relaxed);
                        // The receiver may have drained the queue before the flag was set.
                        // A second send wakes it if it has gone back to waiting for an event.
                        let _ = tx.try_send(ev);
                    }
                    // 接收方已退出（正在换工作区）：丢弃即可，回调里不能阻塞
                    Err(mpsc::TrySendError::Disconnected(_)) => {}
                },
                Ok(_) => {}
                Err(e) => {
                    // 监听出错 = 事件可能丢了：不能只 log，必须置 lost 让下一批 rescan，
                    // 否则编译脏集还以为可信、decide 跳过全扫 → 漏编。
                    log::warn!("文件监听出错：{e}");
                    lost_cb.store(true, Ordering::Relaxed);
                }
            }
        })
        .map_err(|e| format!("无法创建文件监听：{e}"))?;
        watcher
            .watch(&primary, RecursiveMode::Recursive)
            .map_err(|e| format!("无法监听工作区 {}：{e}", display_path(&primary)))?;
        for r in &roots {
            if r == &primary {
                continue;
            }
            if let Err(e) = watcher.watch(r, RecursiveMode::Recursive) {
                log::warn!("链接工程 {} 监听未启动：{e}", display_path(r));
            }
        }
        // 版本控制页的增量缓存给**每个**根记账。登记时会把「脏集合不可信」置上：
        // 监听开始之前（应用没跑、切工作区期间）发生了什么谁也不知道。
        for r in &roots {
            crate::svn_status_cache::watch_root(r);
        }
        // 编译脏集同理：启动 / 切工作区先作废，首轮 decide 全扫建基线后才可信。
        crate::compile_dirty::invalidate(&primary);

        let stop = Arc::new(AtomicBool::new(false));
        let stop_thread = Arc::clone(&stop);
        std::thread::Builder::new()
            .name("nc-fs-watch".to_string())
            .spawn(move || {
                // add 的主根参数：非 SVN 通道仍只认主工程（工作区根口径）
                let mut batch = Batcher::new(primary.clone(), roots);
                loop {
                    if stop_thread.load(Ordering::Relaxed) {
                        break;
                    }
                    let next = match batch.wait(Instant::now()) {
                        Some(wait) => rx.recv_timeout(wait),
                        None => rx.recv().map_err(|_| RecvTimeoutError::Disconnected),
                    };
                    if stop_thread.load(Ordering::Relaxed) {
                        break;
                    }
                    match next {
                        // 丢了事件时平台给的补偿信号（need_rescan）在 add 里并入：
                        // 宁可让前端重读一遍，也别一直显示旧树
                        Ok(ev) => batch.add(&primary, &ev, Instant::now()),
                        Err(RecvTimeoutError::Timeout) => batch.flush(&emit),
                        // 生产端（watcher 回调里的 tx）没了：循环自行结束，不空转
                        Err(RecvTimeoutError::Disconnected) => break,
                    }
                    if lost.swap(false, Ordering::Relaxed) {
                        batch.mark_lost(Instant::now());
                    }
                    if batch.due(Instant::now()) {
                        batch.flush(&emit);
                    }
                }
            })
            .map_err(|e| format!("无法启动文件监听线程：{e}"))?;

        Ok(Self {
            _watcher: watcher,
            stop,
        })
    }
}

impl Drop for WorkspaceWatcher {
    fn drop(&mut self) {
        // 监听句柄随后关闭通道，唤醒正在等待的合并线程。
        self.stop.store(true, Ordering::Relaxed);
    }
}

// 参数是批里各个独立的待发集合，硬凑成结构体只是把同样的字段换个地方摆
#[allow(clippy::too_many_arguments)]
fn flush(
    pending: &mut BTreeSet<PathBuf>,
    rescan: &mut bool,
    java: &mut BTreeSet<PathBuf>,
    java_overflow: &mut bool,
    review: &mut BTreeSet<PathBuf>,
    review_overflow: &mut bool,
    files_changed: bool,
    emit: &Arc<dyn Fn(WatchBatch) + Send + Sync>,
) {
    if pending.is_empty() && !*rescan && java.is_empty() && !*java_overflow && review.is_empty() {
        return;
    }
    // 超过单批上限时列表只带得走前 MAX_DIRS 个。剩下的不能就这么丢了——
    // 让前端把已读目录整体重读一遍（它本来就只读用户展开过的那几层）。
    let overflow = pending.len() > MAX_DIRS;
    let batch = WatchBatch {
        dirs: dirs_payload(pending),
        rescan: *rescan || overflow,
        java: java.iter().map(|p| display_path(p)).collect(),
        java_overflow: *java_overflow,
        review: review.iter().map(|p| display_path(p)).collect(),
        review_overflow: *review_overflow,
        files_changed,
    };
    *rescan = false;
    pending.clear();
    java.clear();
    *java_overflow = false;
    review.clear();
    *review_overflow = false;
    emit(batch);
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{CreateKind, DataChange, MetadataKind, ModifyKind, RenameMode};
    use notify::EventKind as K;

    fn root() -> PathBuf {
        PathBuf::from("C:\\work").join("aier")
    }

    #[test]
    fn 元数据目录整棵不看() {
        let deep = root()
            .join(".svn")
            .join("pristine")
            .join("ab")
            .join("x.svn-base");
        assert!(is_ignored(&deep));
        // 大小写不敏感（Windows 同一目录）
        assert!(is_ignored(&root().join(".SVN").join("entries")));
        assert!(!is_ignored(
            &root().join("newar").join("src").join("A.java")
        ));
        // 名字里含 `.svn` 但不是这个目录名，不能误伤
        assert!(!is_ignored(&root().join("newar").join("my.svn.notes")));
    }

    #[test]
    fn 只有增删改名才刷新目录列表() {
        assert!(needs_tree_refresh(&K::Create(CreateKind::File)));
        assert!(needs_tree_refresh(&K::Remove(
            notify::event::RemoveKind::File
        )));
        assert!(needs_tree_refresh(&K::Modify(ModifyKind::Name(
            RenameMode::Both
        ))));
        assert!(needs_tree_refresh(&K::Any));
        // 内容 / 属性变化不改变目录里有哪些项
        assert!(!needs_tree_refresh(&K::Modify(ModifyKind::Data(
            DataChange::Content
        ))));
        assert!(!needs_tree_refresh(&K::Modify(ModifyKind::Metadata(
            MetadataKind::WriteTime
        ))));
        assert!(!needs_tree_refresh(&K::Access(
            notify::event::AccessKind::Any
        )));
    }

    #[test]
    fn 事件落到父目录且去重() {
        let mut out = BTreeSet::new();
        affected_dirs(
            &root(),
            &[
                root().join("newar").join("src").join("A.java"),
                root().join("newar").join("src").join("B.java"),
                root().join("newar").join("src").join("sub").join("C.java"),
            ],
            &mut out,
        );
        let src = root().join("newar").join("src");
        assert_eq!(out.len(), 2);
        assert!(out.contains(&src));
        assert!(out.contains(&src.join("sub")));
    }

    #[test]
    fn 工作区外与元数据目录被丢掉() {
        let mut out = BTreeSet::new();
        affected_dirs(
            &root(),
            &[
                PathBuf::from("C:\\elsewhere").join("X.java"),
                root().join(".svn").join("entries"),
            ],
            &mut out,
        );
        assert!(out.is_empty());
    }

    #[test]
    fn 载荷有上限() {
        let mut dirs = BTreeSet::new();
        for i in 0..(MAX_DIRS + 10) {
            dirs.insert(root().join(format!("m{i}")));
        }
        assert_eq!(dirs_payload(&dirs).len(), MAX_DIRS);
    }

    #[test]
    fn 目录过多时改为全量重扫() {
        let (tx, rx) = mpsc::channel::<WatchBatch>();
        let emit: Arc<dyn Fn(WatchBatch) + Send + Sync> = Arc::new(move |b| {
            let _ = tx.send(b);
        });

        let mut pending = BTreeSet::new();
        for i in 0..=MAX_DIRS {
            pending.insert(root().join(format!("m{i}")));
        }
        let mut rescan = false;
        let (mut java, mut java_overflow) = (BTreeSet::new(), false);
        let (mut review, mut review_overflow) = (BTreeSet::new(), false);
        flush(
            &mut pending,
            &mut rescan,
            &mut java,
            &mut java_overflow,
            &mut review,
            &mut review_overflow,
            false,
            &emit,
        );
        let batch = rx.try_recv().expect("应当发了一批");
        assert_eq!(batch.dirs.len(), MAX_DIRS);
        // 装不下的目录不能静默丢掉，否则它们会一直停在旧内容
        assert!(batch.rescan, "超过单批上限必须改成全量重扫");
        assert!(pending.is_empty() && !rescan);

        // 没超上限时不该无谓地全量重扫
        pending.insert(root().join("one"));
        flush(
            &mut pending,
            &mut rescan,
            &mut java,
            &mut java_overflow,
            &mut review,
            &mut review_overflow,
            false,
            &emit,
        );
        assert!(!rx.try_recv().expect("应当又发了一批").rescan);
    }

    fn ev(kind: K, path: PathBuf) -> notify::Event {
        notify::Event::new(kind).add_path(path)
    }

    #[test]
    fn 库来源判定只认目录收录的扩展名() {
        let r = root();
        assert!(is_library_path(&r.join("lib/a.jar")));
        assert!(is_library_path(&r.join("out/p/B.class")));
        assert!(is_library_path(&r.join(".classpath")));
        assert!(is_library_path(&r.join("src/p/A.java")));
        // 反例：二进制与元数据目录里的同名文件不该触发库目录重扫
        assert!(!is_library_path(&r.join("img/logo.png")));
        assert!(!is_library_path(&r.join(".git/x.jar")));
    }

    #[test]
    fn jar_改动置库脏标志_flush_后复位() {
        let r = root();
        let mut b = Batcher::new(r.clone(), vec![r.clone()]);
        let content = K::Modify(ModifyKind::Data(DataChange::Content));
        b.add(&r, &ev(content, r.join("lib/a.jar")), Instant::now());
        assert!(b.library);
        let emit: Arc<dyn Fn(WatchBatch) + Send + Sync> = Arc::new(|_| {});
        b.flush(&emit);
        assert!(!b.library);
        // 反例：纯图片内容改动不失效库目录
        b.add(&r, &ev(content, r.join("img/logo.png")), Instant::now());
        assert!(!b.library);
    }

    #[test]
    fn 回调里先过滤再入队() {
        let src = root().join("newar").join("src");
        assert!(worth_queueing(
            &ev(K::Create(CreateKind::File), src.join("A.java")),
            &[root()]
        ));
        // 编译改 .class 内容、.svn 里的新建：都不进队列
        assert!(!worth_queueing(
            &ev(
                K::Modify(ModifyKind::Data(DataChange::Content)),
                src.join("A.class")
            ),
            &[root()]
        ));
        // 外部改 .java 内容：树不用刷新，但必须送进队列让构建引擎知道
        assert!(worth_queueing(
            &ev(
                K::Modify(ModifyKind::Data(DataChange::Content)),
                src.join("A.java")
            ),
            &[root()]
        ));
        // AI 改的非 .java 文本：树不用刷新，但要进审查时间线
        assert!(worth_queueing(
            &ev(
                K::Modify(ModifyKind::Data(DataChange::Content)),
                src.join("mapper").join("A.xml")
            ),
            &[root()]
        ));
        assert!(worth_queueing(
            &ev(
                K::Modify(ModifyKind::Data(DataChange::Content)),
                src.join("init.sql")
            ),
            &[root()]
        ));
        // 二进制内容（编译产物 / jar 内容）不进队列
        assert!(!worth_queueing(
            &ev(
                K::Modify(ModifyKind::Data(DataChange::Content)),
                src.join("A.class")
            ),
            &[root()]
        ));
        // 属性变化（改时间戳）不算内容变更，不刷新树、不进审查时间线；
        // 但 SVN 的 modified 判据就是 mtime + size，`touch` 一下它就报 M，
        // 所以这条必须进队列——只在 Batcher 里落到 svn 通道（见下一个测试）
        assert!(worth_queueing(
            &ev(
                K::Modify(ModifyKind::Metadata(MetadataKind::WriteTime)),
                src.join("A.xml")
            ),
            &[root()]
        ));
        assert!(!worth_queueing(
            &ev(K::Create(CreateKind::File), root().join(".svn").join("tmp")),
            &[root()]
        ));
        // 平台说可能丢事件：必须送
        let lost = notify::Event::new(K::Other).set_flag(notify::event::Flag::Rescan);
        assert!(worth_queueing(&lost, &[root()]));
    }

    /// SVN 脏集只收「可能让 `svn status` 变结论」的路径。
    ///
    /// 多收的后果只是多扫一个模块（慢），**少收的后果是改动在界面上根本不存在**，
    /// 所以这里把「构建产物」与「元数据目录」两条边界都钉住。
    #[test]
    fn svn_脏集只收会让状态变的东西() {
        let src = root().join("newar").join("src");
        assert!(svn_relevant(&src.join("A.java"), &root()));
        assert!(svn_relevant(&src.join("readme.txt"), &root()));
        // 构建产物与归档：svn_view 的忽略规则本来就不把它们当改动
        assert!(!svn_relevant(
            &root().join("newar").join("classes").join("A.class"),
            &root()
        ));
        assert!(!svn_relevant(
            &root().join("newar").join("out").join("x.txt"),
            &root()
        ));
        assert!(!svn_relevant(&src.join("A.jar"), &root()));
        // 元数据目录认 entries（format 10）与 wc.db（1.7+）：它们变了说明纳管情况
        // 变了（add / delete / commit / update）；其余元数据是高频写
        assert!(svn_relevant(
            &root().join("newar").join(".svn").join("entries"),
            &root()
        ));
        assert!(!svn_relevant(
            &root().join("newar").join(".svn").join("tmp"),
            &root()
        ));
        assert!(!svn_relevant(
            &root()
                .join("newar")
                .join(".svn")
                .join("text-base")
                .join("A.java.svn-base"),
            &root()
        ));
    }

    /// 回归（SVNKit 1.10.11 双格式）：1.7+ 副本的纳管变更只写 `.svn/wc.db`，
    /// `entries` 是占位内容不会变。只认 entries 会让外部 add/delete 完全不可见。
    #[test]
    fn svn_元数据认_wc_db_但不认它的临时文件() {
        let svn = root().join("newar").join(".svn");
        assert!(
            svn_relevant(&svn.join("wc.db"), &root()),
            "1.7+ 副本的纳管变更"
        );
        // SQLite 的 WAL / journal 一次事务写好几遍，认了就是噪音
        assert!(!svn_relevant(&svn.join("wc.db-wal"), &root()));
        assert!(!svn_relevant(&svn.join("wc.db-journal"), &root()));
        // 同名但不在 .svn 下的普通文件走常规判定，不受这条特例影响
        assert!(svn_relevant(&root().join("newar").join("wc.db"), &root()));
    }

    /// 回归：忽略规则只看**相对路径**。工作区根自己叫 out / target / bin 时，
    /// 传绝对路径会让每个文件都被判忽略 ⇒ 脏集永远空 ⇒ 改动再也不出现。
    #[test]
    fn svn_忽略规则不受工作区根目录名影响() {
        for bad in ["out", "target", "classes", "bin"] {
            let r = PathBuf::from("D:/dev").join(bad).join("newar");
            let f = r.join("src").join("A.java");
            assert!(svn_relevant(&f, &r), "根叫 {bad} 时源码仍要进脏集");
            // 工程内部真正的构建产物目录照样忽略
            assert!(!svn_relevant(&r.join("classes").join("B.java"), &r));
            assert!(!svn_relevant(&r.join("out").join("x.txt"), &r));
        }
    }

    /// `touch` 一个 .txt：SVN 会报 modified，但树、审查、编译三条通道都不该动。
    #[test]
    fn 只看时间戳的改动只进_svn_通道() {
        let (tx, rx) = mpsc::channel::<WatchBatch>();
        let emit: Arc<dyn Fn(WatchBatch) + Send + Sync> = Arc::new(move |x| drop(tx.send(x)));
        let now = Instant::now();
        let mut b = Batcher::new(root(), vec![root()]);
        let f = root().join("newar").join("readme.txt");
        b.add(
            &root(),
            &ev(
                K::Modify(ModifyKind::Metadata(MetadataKind::WriteTime)),
                f.clone(),
            ),
            now,
        );
        assert_eq!(b.svn.len(), 1, "SVN 通道必须记住这次 touch");
        assert!(b.svn.contains(&f));
        assert!(!b.due(now), "不是急件，等合并窗口");
        b.flush(&emit);
        assert!(b.svn.is_empty(), "发完清空");
        assert!(
            rx.try_recv().is_err(),
            "没有任何需要前端处理的通道，不该发批次"
        );
    }

    /// SVN 路径装不下时要把本轮标成「脏集合不完整」——增量刷新据此退回全量。
    #[test]
    fn svn_路径过多时标成不完整() {
        let now = Instant::now();
        let mut b = Batcher::new(root(), vec![root()]);
        let src = root().join("newar").join("src");
        for i in 0..(MAX_SVN + 3) {
            b.add(
                &root(),
                &ev(
                    K::Modify(ModifyKind::Data(DataChange::Content)),
                    src.join(format!("f{i}.txt")),
                ),
                now,
            );
        }
        assert_eq!(b.svn.len(), MAX_SVN);
        assert!(b.svn_overflow, "装不下的路径不能静默丢掉");
    }

    /// 多工程：链接工程的改动必须记在**它自己**的账上。
    ///
    /// 记到主根（工作区根）的后果是双向的：主根的缓存里多出不属于它的模块
    /// （白扫一轮），而链接工程永远不脏（它的增量刷新永远等不到标记）。
    #[test]
    fn svn_脏标记按归属根分账() {
        let primary = root();
        let linked = PathBuf::from("C:\\aim");
        let mut b = Batcher::new(primary.clone(), vec![primary.clone(), linked.clone()]);
        let content = K::Modify(ModifyKind::Data(DataChange::Content));
        b.add(
            &primary,
            &ev(content, primary.join("pu").join("A.java")),
            Instant::now(),
        );
        b.add(
            &primary,
            &ev(content, linked.join("ic").join("B.java")),
            Instant::now(),
        );
        let emit: Arc<dyn Fn(WatchBatch) + Send + Sync> = Arc::new(|_| {});
        b.flush(&emit);
        let main_dirty = crate::svn_status_cache::dirty_snapshot(&primary)
            .modules
            .expect("主根应该被记了脏");
        assert!(main_dirty.contains("pu"), "主工程自己的模块照记");
        assert!(!main_dirty.contains("ic"), "链接工程的模块不能记到主根账上");
        let linked_dirty = crate::svn_status_cache::dirty_snapshot(&linked)
            .modules
            .expect("链接工程应该被记了脏");
        assert_eq!(
            linked_dirty,
            BTreeSet::from(["ic".to_string()]),
            "链接工程的模块记在它自己的账上"
        );
    }

    #[test]
    fn 持续事件最多合并一个截止期() {
        let t0 = Instant::now();
        let mut b = Batcher::new(root(), vec![root()]);
        let src = root().join("newar").join("src");
        // 每 100ms 来一个事件（比 DEBOUNCE 短，旧逻辑永远等不到超时）。
        // 用非 .java 的普通文件：.java 改动是 urgent，350ms 就会发（见下一个断言）。
        let mut now = t0;
        let mut flushed_at = None;
        for i in 0..30 {
            b.add(
                &root(),
                &ev(K::Create(CreateKind::File), src.join(format!("F{i}.xml"))),
                now,
            );
            if b.due(now) {
                flushed_at = Some(now.duration_since(t0));
                break;
            }
            // 等待时间不能越过本批截止点
            assert!(b.wait(now).unwrap() <= MAX_WAIT.saturating_sub(now.duration_since(t0)));
            now += Duration::from_millis(100);
        }
        let at = flushed_at.expect("持续写入时也必须按期发出");
        assert!(
            at >= MAX_WAIT && at < MAX_WAIT + Duration::from_millis(100),
            "{at:?}"
        );

        // 发完后状态清空，空批等待下一条事件。
        let (tx, rx) = mpsc::channel::<WatchBatch>();
        let emit: Arc<dyn Fn(WatchBatch) + Send + Sync> = Arc::new(move |x| drop(tx.send(x)));
        b.flush(&emit);
        assert_eq!(rx.try_recv().unwrap().dirs.len(), 1);
        assert!(!b.due(now) && b.wait(now).is_none());

        // 队列溢出丢了事件：合并一个窗口后要求全量重读
        b.mark_lost(now);
        assert!(!b.due(now));
        assert!(b.due(now + DEBOUNCE));
        b.flush(&emit);
        assert!(rx.try_recv().unwrap().rescan);
    }

    /// 非 .java 文本的内容改动要进审查通道，且与自动编译的 `.java` 通道分开。
    #[test]
    fn 审查通道收录所有文本内容改动() {
        let (tx, rx) = mpsc::channel::<WatchBatch>();
        let emit: Arc<dyn Fn(WatchBatch) + Send + Sync> = Arc::new(move |x| drop(tx.send(x)));
        let src = root().join("newar").join("src");
        let now = Instant::now();
        let mut b = Batcher::new(root(), vec![root()]);
        for f in [
            "A.java",
            "mapper/B.xml",
            "init.sql",
            "web.js",
            "app.properties",
        ] {
            b.add(
                &root(),
                &ev(
                    K::Modify(ModifyKind::Data(DataChange::Content)),
                    src.join(f),
                ),
                now,
            );
        }
        // 编译写出的二进制内容不算可审查改动
        b.add(
            &root(),
            &ev(
                K::Modify(ModifyKind::Data(DataChange::Content)),
                src.join("A.class"),
            ),
            now,
        );
        b.flush(&emit);
        let batch = rx.try_recv().expect("应当发了一批");
        assert_eq!(batch.review.len(), 5);
        assert!(!batch.review_overflow);
        // 编译队列只认 .java
        assert_eq!(batch.java.len(), 1);
        // 纯内容改动不动目录树
        assert!(batch.dirs.is_empty() && !batch.rescan && !batch.files_changed);
        // 发完后状态清空，再 flush 不再发第二批（空批直接返回）
        b.flush(&emit);
        assert!(rx.try_recv().is_err());
    }

    /// 可审查文件超过上限：只提示，不当真逐个送（前端会显示「请手动」）。
    #[test]
    fn 审查通道超上限改为提示() {
        let (tx, rx) = mpsc::channel::<WatchBatch>();
        let emit: Arc<dyn Fn(WatchBatch) + Send + Sync> = Arc::new(move |x| drop(tx.send(x)));
        let src = root().join("newar").join("src");
        let now = Instant::now();
        let mut b = Batcher::new(root(), vec![root()]);
        for i in 0..(MAX_REVIEW + 5) {
            b.add(
                &root(),
                &ev(
                    K::Modify(ModifyKind::Data(DataChange::Content)),
                    src.join(format!("f{i}.xml")),
                ),
                now,
            );
        }
        b.flush(&emit);
        let batch = rx.try_recv().expect("应当发了一批");
        assert_eq!(batch.review.len(), MAX_REVIEW);
        assert!(batch.review_overflow);
    }

    /// 空批次直接返回，不发事件（内容变化只落在不可审查文件上时）。
    #[test]
    fn 只有二进制内容改动时不发批次() {
        let (tx, rx) = mpsc::channel::<WatchBatch>();
        let emit: Arc<dyn Fn(WatchBatch) + Send + Sync> = Arc::new(move |x| drop(tx.send(x)));
        let src = root().join("newar").join("src");
        let now = Instant::now();
        let mut b = Batcher::new(root(), vec![root()]);
        b.add(
            &root(),
            &ev(
                K::Modify(ModifyKind::Data(DataChange::Content)),
                src.join("A.class"),
            ),
            now,
        );
        b.flush(&emit);
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn 文件集变动才标记_files_changed() {
        let (tx, rx) = mpsc::channel::<WatchBatch>();
        let emit: Arc<dyn Fn(WatchBatch) + Send + Sync> = Arc::new(move |x| drop(tx.send(x)));
        let src = root().join("newar").join("src");
        let now = Instant::now();

        // 新建 .java：文件集变了
        let mut b = Batcher::new(root(), vec![root()]);
        b.add(
            &root(),
            &ev(K::Create(CreateKind::File), src.join("A.java")),
            now,
        );
        b.flush(&emit);
        assert!(rx.try_recv().unwrap().files_changed);

        // 只改内容：文件集没变，且发完后标志已复位
        b.add(
            &root(),
            &ev(
                K::Modify(ModifyKind::Data(DataChange::Content)),
                src.join("A.java"),
            ),
            now,
        );
        b.flush(&emit);
        assert!(!rx.try_recv().unwrap().files_changed);

        // 丢事件要求全量重读：文件集未知，按已变处理
        b.mark_lost(now);
        b.flush(&emit);
        assert!(rx.try_recv().unwrap().files_changed);
    }

    #[test]
    fn 持续溢出不会逐事件触发全量重读() {
        let t0 = Instant::now();
        let mut b = Batcher::new(root(), vec![root()]);
        let (tx, rx) = mpsc::channel::<WatchBatch>();
        let emit: Arc<dyn Fn(WatchBatch) + Send + Sync> = Arc::new(move |x| drop(tx.send(x)));
        for ms in 0..2000 {
            let now = t0 + Duration::from_millis(ms);
            b.mark_lost(now);
            if b.due(now) {
                b.flush(&emit);
            }
        }
        let batches: Vec<_> = rx.try_iter().collect();
        assert!(!batches.is_empty());
        assert!(batches.len() <= 6, "两秒内只允许按合并窗口重扫");
        assert!(batches.iter().all(|batch| batch.rescan));
    }

    #[test]
    fn 改名两边各落一个目录() {
        let a = root().join("newar").join("src");
        let b = root().join("newar").join("test");
        let mut out = BTreeSet::new();
        affected_dirs(&root(), &[a.join("A.java"), b.join("A.java")], &mut out);
        assert!(out.contains(&a) && out.contains(&b));
    }

    /// 真 OS 监听 + 合并窗口 + 事件推送整条链路：纯函数全绿也可能因为通道/线程接错而一枪不放。
    #[test]
    fn 真实监听报出新建文件的父目录() {
        let dir = tempfile::tempdir().unwrap();
        // macOS 的 FSEvents 交回真实路径（/var → /private/var），notify 内部也按
        // canonical 路径匹配监听根；用非 canonical 的临时目录会让事件被平台侧丢掉，
        // 与合并窗口无关。Windows 保持原样，避免 \\?\ 前缀干扰事件路径比较。
        #[cfg(unix)]
        let root = dir.path().canonicalize().unwrap();
        #[cfg(windows)]
        let root = dir.path().to_path_buf();
        let (tx, rx) = mpsc::channel::<WatchBatch>();
        let emit: Arc<dyn Fn(WatchBatch) + Send + Sync> = Arc::new(move |batch| {
            let _ = tx.send(batch);
        });
        let _watcher = WorkspaceWatcher::start(root.clone(), Vec::new(), emit).unwrap();

        // FSEvents（macOS）的事件流是异步就绪的：start 返回后立刻写一次文件，事件可能
        // 落在监听真正生效之前。固定 sleep 猜不中窗口，改成「写一次、等一小会儿」重试；
        // 断言没放松——仍要求某一批事件里出现工作区根，只是不再赌首次写入的时序。
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut attempt = 0u32;
        loop {
            std::fs::write(root.join(format!("external-{attempt}.txt")), "x").unwrap();
            attempt += 1;
            match rx.recv_timeout(Duration::from_millis(500)) {
                Ok(got) if got.dirs.iter().any(|d| Path::new(d) == root) => break,
                Ok(_) | Err(RecvTimeoutError::Timeout) => {
                    assert!(
                        Instant::now() < deadline,
                        "10 秒内没有收到工作区根的刷新事件（写了 {attempt} 次）"
                    );
                }
                Err(RecvTimeoutError::Disconnected) => panic!("事件通道被关闭"),
            }
        }
    }

    /// `.svn` 目录里的写入不能变成刷新事件（NC 工作副本里这类写入最密集）。
    #[test]
    fn 真实监听不报元数据目录() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_path_buf();
        let (tx, rx) = mpsc::channel::<WatchBatch>();
        let emit: Arc<dyn Fn(WatchBatch) + Send + Sync> = Arc::new(move |batch| {
            let _ = tx.send(batch);
        });
        let _watcher = WorkspaceWatcher::start(root.clone(), Vec::new(), emit).unwrap();

        let svn = root.join(".svn");
        std::fs::create_dir_all(&svn).unwrap();
        std::fs::write(svn.join("entries"), "x").unwrap();
        assert!(
            rx.recv_timeout(Duration::from_millis(1200)).is_err(),
            "`.svn` 里的改动不该触发刷新"
        );
    }
}
