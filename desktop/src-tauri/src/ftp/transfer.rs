//! 传输队列：上传、下载每个选中项排一项，一个后台线程依次执行，传输中可以接着追加。
//!
//! 和发版任务一样由后端持有：「关窗时释放界面内存」会销毁 WebView，进度只在 React 里就会丢。
//!
//! 文件先传成 独立临时文件，核对大小后再改名：传到一半断了，
//! 目标位置也不会出现半截的同名文件。每一项单独连一次，不占浏览用的连接。

use std::collections::{HashSet, VecDeque};
use std::path::Path;
#[cfg(test)]
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use super::paths::join;
use super::plan::{local_target, plan_down, plan_up};
use super::remote::{self, Remote};
use super::store::{FtpConflict, FtpServer};
use crate::app_error::AppError;

pub const EVENT: &str = "ftp:transfers";
/// 进度事件最多这么频繁：一个 64KB 块发一次会把前端刷爆。
const PROGRESS_EVERY: Duration = Duration::from_millis(250);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Direction {
    Up,
    Down,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    Waiting,
    Running,
    Ok,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Transfer {
    pub id: u64,
    pub server_id: String,
    pub server: String,
    pub direction: Direction,
    pub name: String,
    pub is_dir: bool,
    pub to_dir: String,
    pub phase: Phase,
    pub files_done: usize,
    pub files_total: usize,
    pub skipped: usize,
    pub sent: u64,
    pub total: u64,
    pub msg: String,
}

/// 选中的一项。远程项是不是文件夹以列表为准（FTP 单查一个路径分不出来），前端传过来。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pick {
    pub name: String,
    pub is_dir: bool,
}

/// 目标已有同名文件时怎么办：「询问」= 只覆盖用户在弹窗里选了覆盖的（相对目标目录的路径），
/// 传输时才新出现的同名一律跳过。
#[derive(Debug, Clone, Default)]
pub struct Rule {
    pub policy: FtpConflict,
    pub overwrite: HashSet<String>,
}

impl Rule {
    fn allows(&self, rel: &str) -> bool {
        match self.policy {
            FtpConflict::Overwrite => true,
            FtpConflict::Skip => false,
            FtpConflict::Ask => self.overwrite.contains(rel),
        }
    }
}

pub struct Job {
    pub server: FtpServer,
    pub password: String,
    pub direction: Direction,
    pub from_dir: String,
    pub pick: Pick,
    pub to_dir: String,
    pub rule: Rule,
    /// 上传时插在每个文件扩展名前的后缀（已渲染），下载不用。
    pub suffix: String,
}

/// 队列变化通知到哪里：应用里是前端事件 + 桌面通知，测试里什么也不做。
pub trait Sink: Send + Sync {
    fn changed(&self, items: &[Transfer]);
    fn finished(&self, summary: &str);
}

impl Sink for AppHandle {
    fn changed(&self, items: &[Transfer]) {
        if let Err(e) = self.emit(EVENT, items) {
            log::warn!("推送传输进度失败：{e}");
        }
    }
    fn finished(&self, summary: &str) {
        // 窗口在前台时传输列表就看得到，不再弹桌面通知
        let focused = self
            .get_webview_window("main")
            .and_then(|w| w.is_focused().ok())
            .unwrap_or(false);
        if !focused {
            crate::notify_toast(self, summary);
        }
    }
}

struct Queue {
    items: Vec<Transfer>,
    jobs: VecDeque<(u64, Job)>,
    running: bool,
    seq: u64,
    /// 这一轮（从队列开始跑到跑空）的结果，给桌面通知用。
    ok: usize,
    failed: usize,
}

static QUEUE: Mutex<Queue> = Mutex::new(Queue {
    items: Vec::new(),
    jobs: VecDeque::new(),
    running: false,
    seq: 0,
    ok: 0,
    failed: 0,
});
/// 要中止的那一项（正在跑的）。按 id 而不是全局开关：取消后马上追加的不能被误伤。
static CANCEL: AtomicU64 = AtomicU64::new(0);

fn queue() -> MutexGuard<'static, Queue> {
    QUEUE.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn snapshot() -> Vec<Transfer> {
    queue().items.clone()
}

fn update(sink: &dyn Sink, id: u64, f: impl FnOnce(&mut Transfer)) {
    let items = {
        let mut q = queue();
        let Some(t) = q.items.iter_mut().find(|t| t.id == id) else {
            return;
        };
        f(t);
        q.items.clone()
    };
    sink.changed(&items);
}

/// 加入队列，队列没在跑就启动后台线程。判断「在不在跑」和追加在同一把锁里，
/// 不会出现线程刚退出、新加的项没人跑。
pub fn enqueue(sink: Arc<dyn Sink>, jobs: Vec<Job>) -> Vec<Transfer> {
    let (items, start) = {
        let mut q = queue();
        for job in jobs {
            q.seq += 1;
            let id = q.seq;
            q.items.push(Transfer {
                id,
                server_id: job.server.id.clone(),
                server: job.server.name.clone(),
                direction: job.direction,
                name: job.pick.name.clone(),
                is_dir: job.pick.is_dir,
                to_dir: job.to_dir.clone(),
                phase: Phase::Waiting,
                files_done: 0,
                files_total: 0,
                skipped: 0,
                sent: 0,
                total: 0,
                msg: String::new(),
            });
            q.jobs.push_back((id, job));
        }
        let start = !q.running;
        q.running = true;
        (q.items.clone(), start)
    };
    sink.changed(&items);
    if start {
        let sink = sink.clone();
        std::thread::spawn(move || worker(&*sink));
    }
    items
}

/// 全部取消：排队的直接标成已取消，正在传的中止并删掉临时文件，已传完的不动。
pub fn cancel(sink: &dyn Sink) {
    let items = {
        let mut q = queue();
        q.jobs.clear();
        for t in &mut q.items {
            match t.phase {
                Phase::Waiting => {
                    t.phase = Phase::Cancelled;
                    t.msg = "已取消，没有传".into();
                }
                Phase::Running => CANCEL.store(t.id, Ordering::SeqCst),
                _ => {}
            }
        }
        q.items.clone()
    };
    sink.changed(&items);
}

/// 清除已结束的项，排队和正在传的留着。
pub fn clear(sink: &dyn Sink) {
    let items = {
        let mut q = queue();
        q.items
            .retain(|t| matches!(t.phase, Phase::Waiting | Phase::Running));
        q.items.clone()
    };
    sink.changed(&items);
}

fn worker(sink: &dyn Sink) {
    loop {
        let next = {
            let mut q = queue();
            match q.jobs.pop_front() {
                Some((id, job)) => {
                    if let Some(t) = q.items.iter_mut().find(|t| t.id == id) {
                        t.phase = Phase::Running;
                    }
                    Some((id, job))
                }
                None => {
                    q.running = false;
                    let (ok, failed) = (std::mem::take(&mut q.ok), std::mem::take(&mut q.failed));
                    drop(q);
                    if ok + failed > 0 {
                        sink.finished(&summary(ok, failed));
                    }
                    None
                }
            }
        };
        let Some((id, job)) = next else { return };
        update(sink, id, |_| {});
        let mut last = Instant::now();
        let result = remote::open(&job.server, &job.password).and_then(|mut r| {
            let mut on = |ev: Ev| {
                match ev {
                    Ev::Totals(files, bytes) => {
                        update(sink, id, |t| (t.files_total, t.total) = (files, bytes))
                    }
                    Ev::Sent(sent) if last.elapsed() >= PROGRESS_EVERY => {
                        last = Instant::now();
                        update(sink, id, |t| t.sent = sent);
                    }
                    Ev::Sent(_) => {}
                    Ev::FileDone { skipped } => update(sink, id, |t| {
                        t.files_done += 1;
                        t.skipped += usize::from(skipped);
                    }),
                }
                CANCEL.load(Ordering::SeqCst) != id
            };
            match job.direction {
                Direction::Up => run_up(&mut *r, &job, &mut on),
                Direction::Down => run_down(&mut *r, &job, &mut on),
            }
        });
        let ok = result.is_ok();
        update(sink, id, |t| match result {
            Ok(()) => {
                t.phase = Phase::Ok;
                t.sent = t.total;
                t.msg = if t.skipped > 0 {
                    format!("完成，{} 个同名文件已跳过", t.skipped)
                } else {
                    "已完成".into()
                };
            }
            Err(e) if e.code == "ftp.cancelled" => {
                t.phase = Phase::Cancelled;
                t.msg = "已取消，临时文件已删除".into();
            }
            Err(e) => {
                t.phase = Phase::Failed;
                t.msg = if t.files_total > 1 {
                    format!("{}（已完成 {}/{}）", e.detail, t.files_done, t.files_total)
                } else {
                    e.detail
                };
            }
        });
        let mut q = queue();
        if ok {
            q.ok += 1;
        } else {
            q.failed += 1;
        }
    }
}

fn summary(ok: usize, failed: usize) -> String {
    match (ok, failed) {
        (_, 0) => format!("FTP 传输结束：{ok} 项完成"),
        (0, _) => format!("FTP 传输结束：{failed} 项失败或已取消"),
        _ => format!("FTP 传输结束：{ok} 项完成，{failed} 项失败或已取消"),
    }
}

/// 执行一项时报给队列的进展。`Sent` 是这一项累计的字节数。回调返回 `false` = 要取消。
enum Ev {
    Totals(usize, u64),
    Sent(u64),
    FileDone { skipped: bool },
}

fn run_up(r: &mut dyn Remote, job: &Job, on: &mut dyn FnMut(Ev) -> bool) -> Result<(), AppError> {
    let plan = plan_up(&job.from_dir, &job.pick.name, &job.suffix)?;
    on(Ev::Totals(plan.files.len(), plan.bytes()));
    for d in &plan.dirs {
        let path = join(&job.to_dir, d);
        if !r.dir_exists(&path)? {
            r.make_dir(&path)?;
        }
    }
    let mut base = 0;
    for (rel, src, size) in &plan.files {
        let target = join(&job.to_dir, rel);
        let exists = r.stat(&target)?.is_some();
        let done = if exists && !job.rule.allows(rel) {
            false
        } else {
            let action = if exists {
                Action::Overwrite
            } else {
                Action::Upload
            };
            upload_one(r, src, *size, &target, action, &mut |sent| {
                on(Ev::Sent(base + sent))
            })?
        };
        base += size;
        on(Ev::FileDone { skipped: !done });
    }
    Ok(())
}

fn run_down(r: &mut dyn Remote, job: &Job, on: &mut dyn FnMut(Ev) -> bool) -> Result<(), AppError> {
    let plan = plan_down(r, &job.from_dir, &job.pick)?;
    on(Ev::Totals(plan.files.len(), plan.bytes()));
    for d in &plan.dirs {
        let path = local_target(&job.to_dir, d);
        std::fs::create_dir_all(&path)
            .map_err(|e| AppError::io(&format!("建文件夹 {}", path.display()), e))?;
    }
    let mut base = 0;
    for (rel, src, size) in &plan.files {
        let target = local_target(&job.to_dir, rel);
        if target.is_dir() {
            return Err(AppError::input(
                "ftp.exists",
                format!("本地已有同名文件夹 {}，不会用文件盖掉它", target.display()),
            ));
        }
        let exists = target.exists();
        let done = if exists && !job.rule.allows(rel) {
            false
        } else {
            download_one(r, src, *size, &target, exists, &mut |got| {
                on(Ev::Sent(base + got))
            })?
        };
        base += size;
        on(Ev::FileDone { skipped: !done });
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Action {
    Upload,
    /// 目标已有同名文件，允许覆盖。
    Overwrite,
}

/// 传一个文件。返回 `false` = 传完后发现服务器上已有同名文件且没选覆盖，已丢弃本次上传。
fn upload_one(
    r: &mut dyn Remote,
    path: &str,
    total: u64,
    target: &str,
    action: Action,
    progress: &mut dyn FnMut(u64) -> bool,
) -> Result<bool, AppError> {
    let mut file =
        std::fs::File::open(path).map_err(|e| AppError::io(&format!("读取 {path}"), e))?;
    upload_stream(
        r,
        &mut file,
        total,
        target,
        action == Action::Overwrite,
        progress,
    )
}

pub(super) fn nonce() -> Result<String, AppError> {
    let mut bytes = [0; 16];
    rustls::crypto::ring::default_provider()
        .secure_random
        .fill(&mut bytes)
        .map_err(|_| AppError::internal("ftp.random", "生成临时文件名失败"))?;
    Ok(format!("{:032x}", u128::from_be_bytes(bytes)))
}

fn unique_path(r: &mut dyn Remote, target: &str, kind: &str) -> Result<String, AppError> {
    let dir =
        super::paths::parent(target).ok_or_else(|| AppError::input("ftp.path", "缺少目标目录"))?;
    let path = join(&dir, &format!("ncforge-{}.{kind}", nonce()?));
    if r.stat(&path)?.is_some() {
        return Err(AppError::data("ftp.exists", "临时文件名冲突，请重试"));
    }
    Ok(path)
}

pub(super) fn upload_stream(
    r: &mut dyn Remote,
    file: &mut dyn std::io::Read,
    total: u64,
    target: &str,
    overwrite: bool,
    progress: &mut dyn FnMut(u64) -> bool,
) -> Result<bool, AppError> {
    let temp = unique_path(r, target, "uploading")?;
    if let Err(e) = r.put(&temp, file, progress) {
        let _ = r.remove(&temp);
        return Err(e);
    }
    match r.stat(&temp)? {
        Some(st) if st.size == total => {}
        other => {
            let _ = r.remove(&temp);
            let got = other.map_or("没找到".to_string(), |st| format!("{} 字节", st.size));
            return Err(AppError::data(
                "ftp.sizeMismatch",
                format!("传完后核对大小不一致：本地 {total} 字节，服务器上 {got}，已丢弃"),
            ));
        }
    }
    let publish = |r: &mut dyn Remote| {
        let mut backup = None;
        if r.stat(target)?.is_some() {
            if !overwrite {
                return Ok(false);
            }
            if r.dir_exists(target)? {
                return Err(AppError::input("ftp.exists", "远程存在同名目录"));
            }
            // 部分服务器禁止改名覆盖。先保留原件，确认新文件就位后才能清理备份。
            let path = unique_path(r, target, "backup")?;
            r.rename(target, &path).map_err(|e| {
                AppError::data(
                    "ftp.backup",
                    format!("{}，请核对原件及备份 {path}", e.detail),
                )
            })?;
            backup = Some(path);
        }
        if let Err(e) = r.rename(&temp, target) {
            if let Some(path) = backup {
                if !matches!(r.stat(target), Ok(None)) || r.rename(&path, target).is_err() {
                    return Err(AppError::data(
                        "ftp.restore",
                        format!("{}；原件备份在 {path}，请核对 {target}", e.detail),
                    ));
                }
            }
            return Err(e);
        }
        if let Some(path) = backup {
            r.remove(&path).map_err(|e| {
                AppError::data(
                    "ftp.backup",
                    format!("已上传，但未能清理备份 {path}：{}", e.detail),
                )
            })?;
        }
        Ok(true)
    };
    let result = publish(r);
    if !matches!(result, Ok(true)) {
        let _ = r.remove(&temp);
    }
    result
}

/// 下载一个文件，和上传对称：先写独立临时文件，核对大小再改名。
/// 返回 `false` = 下载期间本地出现了同名文件且没选覆盖。
fn download_one(
    r: &mut dyn Remote,
    path: &str,
    total: u64,
    target: &Path,
    overwrite: bool,
    progress: &mut dyn FnMut(u64) -> bool,
) -> Result<bool, AppError> {
    let io = |e| AppError::io(&format!("下载到 {}", target.display()), e);
    let mut temp =
        tempfile::NamedTempFile::new_in(target.parent().unwrap_or(Path::new("."))).map_err(io)?;
    r.get(path, temp.as_file_mut(), progress)?;
    let size = temp.as_file().metadata().map_err(io)?.len();
    if size != total {
        return Err(AppError::data(
            "ftp.sizeMismatch",
            format!("下载后核对大小不一致：服务器上 {total} 字节，收到 {size} 字节，已丢弃"),
        ));
    }
    if overwrite {
        temp.persist(target).map_err(|e| io(e.error))?;
    } else if let Err(e) = temp.persist_noclobber(target) {
        if e.error.kind() == std::io::ErrorKind::AlreadyExists {
            return Ok(false);
        }
        return Err(io(e.error));
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ftp::plan::conflicts;
    use crate::ftp::remote::{cancelled, Entry, Stat};
    use std::collections::{BTreeMap, BTreeSet};
    use std::io::{Read, Write};

    /// 内存里的服务器。`fail_put_after` 模拟传到一半断线。
    #[derive(Default)]
    struct Mem {
        files: BTreeMap<String, Vec<u8>>,
        dirs: BTreeSet<String>,
        fail_put_after: Option<usize>,
        fail_publish: bool,
    }

    fn parent_of(p: &str) -> &str {
        match p.rfind('/') {
            Some(0) => "/",
            Some(i) => &p[..i],
            None => "",
        }
    }

    impl Remote for Mem {
        fn dir_exists(&mut self, p: &str) -> Result<bool, AppError> {
            Ok(p == "/" || self.dirs.contains(p))
        }
        fn make_dir(&mut self, p: &str) -> Result<(), AppError> {
            self.dirs.insert(p.into());
            Ok(())
        }
        fn list(&mut self, dir: &str) -> Result<Vec<Entry>, AppError> {
            let mut out: Vec<Entry> = self
                .dirs
                .iter()
                .filter(|d| parent_of(d) == dir)
                .map(|d| Entry {
                    name: d.rsplit('/').next().unwrap().into(),
                    is_dir: true,
                    size: 0,
                    modified: None,
                })
                .chain(
                    self.files
                        .iter()
                        .filter(|(f, _)| parent_of(f) == dir)
                        .map(|(f, d)| Entry {
                            name: f.rsplit('/').next().unwrap().into(),
                            is_dir: false,
                            size: d.len() as u64,
                            modified: None,
                        }),
                )
                .collect();
            remote::sort_entries(&mut out);
            Ok(out)
        }
        fn stat(&mut self, p: &str) -> Result<Option<Stat>, AppError> {
            Ok(self.files.get(p).map(|d| Stat {
                size: d.len() as u64,
                modified: None,
            }))
        }
        fn put(
            &mut self,
            p: &str,
            src: &mut dyn Read,
            progress: &mut dyn FnMut(u64) -> bool,
        ) -> Result<(), AppError> {
            let mut data = Vec::new();
            src.read_to_end(&mut data).unwrap();
            if let Some(n) = self.fail_put_after {
                self.files.insert(p.into(), data[..n].to_vec());
                return Err(AppError::unavailable("x", "连接中断"));
            }
            let go_on = progress(data.len() as u64);
            self.files.insert(p.into(), data);
            if go_on {
                Ok(())
            } else {
                Err(cancelled())
            }
        }
        fn get(
            &mut self,
            p: &str,
            dst: &mut dyn Write,
            progress: &mut dyn FnMut(u64) -> bool,
        ) -> Result<(), AppError> {
            let data = self.files[p].clone();
            dst.write_all(&data).unwrap();
            if progress(data.len() as u64) {
                Ok(())
            } else {
                Err(cancelled())
            }
        }
        fn rename(&mut self, from: &str, to: &str) -> Result<(), AppError> {
            if self.fail_publish && from.ends_with(".uploading") {
                return Err(AppError::data("ftp.test", "模拟改名失败"));
            }
            let data = self.files.remove(from).unwrap();
            assert!(!self.files.contains_key(to), "改名不能盖掉已有文件");
            self.files.insert(to.into(), data);
            Ok(())
        }
        // 和真服务器一样：删文件删不了目录，删目录只删得了空的（remove_tree 靠这两条判断是不是链接）
        fn remove(&mut self, p: &str) -> Result<(), AppError> {
            match self.files.remove(p) {
                Some(_) => Ok(()),
                None => Err(AppError::input("x", "不是文件")),
            }
        }
        fn remove_dir(&mut self, p: &str) -> Result<(), AppError> {
            if !self.dirs.contains(p) || !self.list(p)?.is_empty() {
                return Err(AppError::input("x", "不是空目录"));
            }
            self.dirs.remove(p);
            Ok(())
        }
        fn encoding_label(&self) -> &'static str {
            "UTF-8"
        }
    }

    static N: AtomicU64 = AtomicU64::new(0);

    fn scratch() -> PathBuf {
        crate::test_support::tmp(&format!("ftp-{}", N.fetch_add(1, Ordering::SeqCst)))
    }

    fn zip(content: &[u8]) -> (PathBuf, String) {
        let dir = scratch();
        let path = dir.join("7691_采购.zip");
        std::fs::write(&path, content).unwrap();
        (dir, path.to_string_lossy().into_owned())
    }

    fn job(
        direction: Direction,
        from_dir: &str,
        name: &str,
        is_dir: bool,
        to_dir: &str,
        policy: FtpConflict,
    ) -> Job {
        Job {
            server: FtpServer::default(),
            password: String::new(),
            direction,
            from_dir: from_dir.into(),
            pick: Pick {
                name: name.into(),
                is_dir,
            },
            to_dir: to_dir.into(),
            rule: Rule {
                policy,
                overwrite: HashSet::new(),
            },
            suffix: String::new(),
        }
    }

    const T: &str = "/patch/7691_采购.zip";

    #[test]
    fn 正式提交保留原包和上线说明且不泄露本机路径() {
        use crate::ftp::launch::{inspect_zip, publish, Submission};
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("7700_测试.zip");
        let mut writer = ::zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
        writer
            .start_file("a.txt", ::zip::write::SimpleFileOptions::default())
            .unwrap();
        writer.write_all(b"content").unwrap();
        writer.finish().unwrap();
        let mut file = inspect_zip(path.to_string_lossy().into_owned()).unwrap();
        file.issue = "7700".into();
        file.note = "测试说明".into();
        let input = || Submission {
            server: FtpServer {
                root: "/project".into(),
                ..Default::default()
            },
            file: file.clone(),
            date: "2026-12-31".into(),
            author: "开发者".into(),
            sources: vec!["环境 A".into()],
        };
        let mut mem = Mem::default();
        let record = publish(&mut mem, dir.path(), input()).unwrap();
        let remote = record.submission.unwrap().remote;
        assert!(remote.starts_with("/project/2026-12-31/7700_测试__开发者__"));
        assert_eq!(mem.files[&remote], std::fs::read(&path).unwrap());
        let info: serde_json::Value =
            serde_json::from_slice(&mem.files[&format!("{remote}.json")]).unwrap();
        assert_eq!(info["issue"], "7700");
        assert_eq!(info["note"], file.note);
        assert_eq!(info["sha256"], file.sha);
        assert!(info.get("path").is_none());
        assert_eq!(mem.files.len(), 2);
        std::fs::write(&path, b"changed").unwrap();
        assert!(publish(&mut mem, dir.path(), input()).is_err());
        assert_eq!(mem.files.len(), 2);
    }

    #[test]
    fn 上传后缀_文件都加_文件夹名不变_查同名用加了后缀的名字() {
        let local = scratch();
        std::fs::create_dir_all(local.join("旧版本/子")).unwrap();
        std::fs::write(local.join("旧版本/子/b.txt"), b"bb").unwrap();
        std::fs::write(local.join("7691_采购.zip"), b"PK").unwrap();
        let l = local.to_string_lossy().into_owned();
        let mut mem = Mem::default();
        mem.dirs.insert("/patch".into());
        mem.files
            .insert("/patch/7691_采购_张三.zip".into(), b"old".to_vec());
        let picks = [Pick {
            name: "7691_采购.zip".into(),
            is_dir: false,
        }];
        let found = conflicts(&mut mem, Direction::Up, &l, &picks, "/patch", "_张三").unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].rel, "7691_采购_张三.zip");
        for name in ["旧版本", "7691_采购.zip"] {
            let mut j = job(
                Direction::Up,
                &l,
                name,
                name == "旧版本",
                "/patch",
                FtpConflict::Overwrite,
            );
            j.suffix = "_张三".into();
            run_up(&mut mem, &j, &mut |_| true).unwrap();
        }
        assert_eq!(mem.files["/patch/旧版本/子/b_张三.txt"], b"bb");
        assert_eq!(mem.files["/patch/7691_采购_张三.zip"], b"PK");
        assert!(!mem.files.contains_key("/patch/7691_采购.zip"));
    }

    #[test]
    fn 改名失败恢复原件且不动同名临时文件() {
        let (dir, path) = zip(b"PK-new");
        let mut mem = Mem {
            fail_publish: true,
            ..Mem::default()
        };
        mem.files.insert(T.into(), b"old".to_vec());
        let other = format!("{T}.uploading");
        mem.files.insert(other.clone(), b"keep".to_vec());
        assert!(upload_one(&mut mem, &path, 6, T, Action::Overwrite, &mut |_| true).is_err());
        assert_eq!(mem.files[T], b"old");
        assert_eq!(mem.files[&other], b"keep");
        let dest = dir.join("test.zip");
        let side = dir.join("test.zip.downloading");
        std::fs::write(&side, b"keep").unwrap();
        download_one(&mut mem, T, 3, &dest, false, &mut |_| true).unwrap();
        assert_eq!(std::fs::read(side).unwrap(), b"keep");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn 先传临时名再改名_不留临时文件() {
        let (dir, path) = zip(b"PK-new");
        let mut mem = Mem::default();
        assert!(upload_one(&mut mem, &path, 6, T, Action::Upload, &mut |_| true).unwrap());
        std::fs::remove_dir_all(dir).unwrap();
        assert_eq!(mem.files.len(), 1);
        assert_eq!(mem.files[T], b"PK-new");
    }

    #[test]
    fn 同名文件_选覆盖才替换_没选就丢弃本次上传() {
        let (dir, path) = zip(b"PK-new");
        let mut mem = Mem::default();
        mem.files.insert(T.into(), b"PK-old".to_vec());
        assert!(!upload_one(&mut mem, &path, 6, T, Action::Upload, &mut |_| true).unwrap());
        assert_eq!(mem.files.len(), 1, "临时文件已删");
        assert_eq!(mem.files[T], b"PK-old");
        assert!(upload_one(&mut mem, &path, 6, T, Action::Overwrite, &mut |_| true).unwrap());
        std::fs::remove_dir_all(dir).unwrap();
        assert_eq!(mem.files[T], b"PK-new");
    }

    #[test]
    fn 断线或取消_删掉临时文件_旧文件不动() {
        let (dir, path) = zip(b"PK-new");
        let mut mem = Mem {
            fail_put_after: Some(3),
            ..Mem::default()
        };
        mem.files.insert(T.into(), b"PK-old".to_vec());
        let e = upload_one(&mut mem, &path, 6, T, Action::Overwrite, &mut |_| true).unwrap_err();
        assert_eq!(e.detail, "连接中断");
        assert_eq!(mem.files.len(), 1);
        assert_eq!(mem.files[T], b"PK-old", "新文件没传完时不能删旧的");
        mem.fail_put_after = None;
        let e = upload_one(&mut mem, &path, 6, T, Action::Overwrite, &mut |_| false).unwrap_err();
        std::fs::remove_dir_all(dir).unwrap();
        assert_eq!(e.code, "ftp.cancelled");
        assert_eq!(mem.files.len(), 1);
        assert_eq!(mem.files[T], b"PK-old");
    }

    #[test]
    fn 大小对不上就丢弃() {
        let (dir, path) = zip(b"PK-new");
        let mut mem = Mem::default();
        let e = upload_one(&mut mem, &path, 99, T, Action::Upload, &mut |_| true).unwrap_err();
        std::fs::remove_dir_all(dir).unwrap();
        assert_eq!(e.code, "ftp.sizeMismatch");
        assert!(mem.files.is_empty());
    }

    #[test]
    fn 上传文件夹_建空目录_同名按规则_下载回来内容一致() {
        let local = scratch();
        std::fs::create_dir_all(local.join("旧版本/子/空")).unwrap();
        std::fs::write(local.join("旧版本/a.txt"), b"aaa").unwrap();
        std::fs::write(local.join("旧版本/子/b.txt"), b"bb").unwrap();
        let l = local.to_string_lossy().into_owned();
        let mut mem = Mem::default();
        mem.dirs.insert("/patch".into());
        mem.files
            .insert("/patch/旧版本/a.txt".into(), b"old".to_vec());
        mem.dirs.insert("/patch/旧版本".into());

        let picks = [Pick {
            name: "旧版本".into(),
            is_dir: true,
        }];
        let found = conflicts(&mut mem, Direction::Up, &l, &picks, "/patch", "").unwrap();
        assert_eq!(
            found.iter().map(|c| c.rel.as_str()).collect::<Vec<_>>(),
            ["旧版本/a.txt"]
        );

        let mut events = Vec::new();
        let j = job(
            Direction::Up,
            &l,
            "旧版本",
            true,
            "/patch",
            FtpConflict::Ask,
        );
        run_up(&mut mem, &j, &mut |ev| {
            if let Ev::FileDone { skipped } = ev {
                events.push(skipped);
            }
            true
        })
        .unwrap();
        assert_eq!(events, [true, false], "a.txt 没选覆盖就跳过，b.txt 上传");
        assert_eq!(mem.files["/patch/旧版本/a.txt"], b"old");
        assert_eq!(mem.files["/patch/旧版本/子/b.txt"], b"bb");
        assert!(mem.dirs.contains("/patch/旧版本/子/空"), "空文件夹也要建");

        let mut j = job(
            Direction::Up,
            &l,
            "旧版本",
            true,
            "/patch",
            FtpConflict::Ask,
        );
        j.rule.overwrite.insert("旧版本/a.txt".into());
        run_up(&mut mem, &j, &mut |_| true).unwrap();
        assert_eq!(mem.files["/patch/旧版本/a.txt"], b"aaa");

        let back = scratch();
        let b = back.to_string_lossy().into_owned();
        let j = job(
            Direction::Down,
            "/patch",
            "旧版本",
            true,
            &b,
            FtpConflict::Skip,
        );
        run_down(&mut mem, &j, &mut |_| true).unwrap();
        assert_eq!(std::fs::read(back.join("旧版本/子/b.txt")).unwrap(), b"bb");
        assert!(back.join("旧版本/子/空").is_dir());
        let leftovers: Vec<_> = std::fs::read_dir(back.join("旧版本"))
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".downloading"))
            .collect();
        assert!(leftovers.is_empty());

        // 设置为跳过：本地已有的不覆盖
        std::fs::write(back.join("旧版本/a.txt"), b"local").unwrap();
        run_down(&mut mem, &j, &mut |_| true).unwrap();
        assert_eq!(std::fs::read(back.join("旧版本/a.txt")).unwrap(), b"local");

        remote::remove_tree(&mut mem, "/patch/旧版本").unwrap();
        assert!(mem.files.is_empty());
        assert_eq!(mem.dirs.iter().collect::<Vec<_>>(), ["/patch"]);
        std::fs::remove_dir_all(local).unwrap();
        std::fs::remove_dir_all(back).unwrap();
    }

    #[test]
    fn 服务器上的恶意文件名_整项失败_不写任何文件() {
        for bad in ["CON", "a:b.txt", "x?.zip"] {
            let mut mem = Mem::default();
            mem.dirs.insert("/d".into());
            mem.files.insert("/d/ok.txt".into(), b"ok".to_vec());
            mem.files.insert(format!("/d/{bad}"), b"evil".to_vec());
            let back = scratch();
            let j = job(
                Direction::Down,
                "/",
                "d",
                true,
                &back.to_string_lossy(),
                FtpConflict::Overwrite,
            );
            let e = run_down(&mut mem, &j, &mut |_| true).unwrap_err();
            assert_eq!(e.code, "ftp.badName", "{bad}");
            assert_eq!(
                std::fs::read_dir(&back).unwrap().count(),
                0,
                "{bad}：一个文件都不写"
            );
            std::fs::remove_dir_all(back).unwrap();
        }
        let j = job(
            Direction::Down,
            "/",
            "..",
            true,
            "C:/x",
            FtpConflict::Overwrite,
        );
        assert_eq!(
            run_down(&mut Mem::default(), &j, &mut |_| true)
                .unwrap_err()
                .code,
            "ftp.badName"
        );
    }

    #[test]
    fn 按日期建目录_逐级建_已有的跳过() {
        let mut r = Mem::default();
        r.dirs.insert("/patch".into());
        remote::ensure_dir(&mut r, "/patch/2026/1230").unwrap();
        remote::ensure_dir(&mut r, "/patch/2026/1230").unwrap();
        assert_eq!(
            r.dirs.iter().collect::<Vec<_>>(),
            ["/patch", "/patch/2026", "/patch/2026/1230"]
        );
    }

    #[test]
    fn 通知文案只列有的结果() {
        assert_eq!(summary(2, 0), "FTP 传输结束：2 项完成");
        assert_eq!(summary(0, 1), "FTP 传输结束：1 项失败或已取消");
        assert_eq!(summary(2, 1), "FTP 传输结束：2 项完成，1 项失败或已取消");
    }
}
