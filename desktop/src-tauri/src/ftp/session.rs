//! 浏览用的连接：每个 FTP 环境缓存连接，切目录、新建、改名、删除不用每次重新登录。
//! 传输另开连接（见 transfer.rs），传大文件时还能接着浏览。
//!
//! 只在阻塞线程里用：SFTP 连接自带 tokio 运行时，在异步上下文里释放会 panic。

use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use super::remote::{self, Remote};
use super::store::FtpServer;
use crate::app_error::AppError;

/// 闲置超过这么久就重连：SFTP 连接 60 秒没动静会被我们自己关掉（IO_TIMEOUT），
/// 不少 FTP 服务器的空闲超时也不长。重连比拿一条已断的连接报错好。
const IDLE: Duration = Duration::from_secs(30);

/// 连接连同建立它时的配置一起存：取用时配置必须完全一样。用户改了主机、账号或指纹，
/// 正在进行的操作之后放回来的旧连接也不会被拿去操作新配置。
type Cached = (FtpServer, Box<dyn Remote>, Instant);
static POOL: Mutex<Vec<Cached>> = Mutex::new(Vec::new());

fn pool() -> MutexGuard<'static, Vec<Cached>> {
    POOL.lock().unwrap_or_else(|e| e.into_inner())
}

fn take_all(id: &str) -> Vec<Cached> {
    let mut pool = pool();
    let (mine, rest): (Vec<_>, Vec<_>) = pool.drain(..).partition(|(s, ..)| s.id == id);
    *pool = rest;
    mine
}

/// 用缓存的连接做一件事，没有、配置变了或太久没用就重连。出错后丢掉这条连接，下次重连：
/// 分不清是连接断了还是操作被拒，重连一次的代价很小。出错不自动重试：删除、改名重做一遍会报不存在。
pub fn with<T>(
    s: &FtpServer,
    password: impl FnOnce() -> Result<String, AppError>,
    f: impl FnOnce(&mut dyn Remote) -> Result<T, AppError>,
) -> Result<T, AppError> {
    // 同一环境并发操作时可能缓存了好几条：取一条能用的，其余不合格的在这里（阻塞线程）释放
    let mut cached = None;
    for (cfg, r, used) in take_all(&s.id) {
        let usable = cfg == *s && used.elapsed() < IDLE;
        if usable && cached.is_none() {
            cached = Some(r);
        } else if usable {
            pool().push((cfg, r, used));
        }
    }
    let mut r = match cached {
        Some(r) => r,
        None => remote::open(s, &password()?)?,
    };
    let out = f(&mut *r);
    if out.is_ok() {
        pool().push((s.clone(), r, Instant::now()));
    }
    out
}

/// 环境改了或删了：丢掉它的全部旧连接，在阻塞线程里释放。
pub fn forget(id: &str) {
    let old = take_all(id);
    if !old.is_empty() {
        tauri::async_runtime::spawn_blocking(move || drop(old));
    }
}
