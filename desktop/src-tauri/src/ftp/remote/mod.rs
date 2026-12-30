//! 三种协议统一成同步接口 [`Remote`]，只在阻塞线程里用。
//!
//! - FTP / FTPS：suppaftp 的同步客户端。控制与数据连接都由这里建 TCP，好设读写超时。
//! - SFTP：russh 只有异步接口，每个连接自带一个单线程运行时，在这个阻塞线程里 `block_on`。
//!
//! 指纹：SFTP 的主机密钥和 FTPS 的证书都按「首次确认后固定」处理，指纹和保存的不一致就不连。
//! FTPS 不走 CA 校验：内网服务器多是自签名证书，固定指纹比 CA 更严；握手签名仍照常校验。

use std::io::{self, Read, Write};
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::WebPkiSupportedAlgorithms;
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{DigitallySignedStruct, SignatureScheme};
use serde::Serialize;
use sha2::{Digest, Sha256};
use suppaftp::list::ListParser;
use suppaftp::types::FileType;
use suppaftp::{FtpError, ImplFtpStream, RustlsConnector, Status, TlsStream};

use super::paths::join;
use super::store::{FtpEncoding, FtpProtocol, FtpServer};
use crate::app_error::AppError;

mod ftp;
mod sftp;

/// 这么久没有任何进展就算断了。按单次读写算，不是整个文件的总时长。
pub const IO_TIMEOUT: Duration = Duration::from_secs(60);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const CHUNK: usize = 64 * 1024;

#[derive(Debug, Clone, PartialEq)]
pub struct Stat {
    pub size: u64,
    /// 修改时间（Unix 秒）；服务器不给就没有。
    pub modified: Option<i64>,
}

/// 目录里的一项（本地和远程共用）。符号链接算文件：递归时不进去，删除时只删链接本身。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified: Option<i64>,
}

/// 文件夹在前，再按名字（不分大小写）。
pub fn sort_entries(entries: &mut [Entry]) {
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
}

pub fn unix_secs(t: SystemTime) -> Option<i64> {
    t.duration_since(UNIX_EPOCH)
        .ok()
        .map(|d| d.as_secs() as i64)
}

pub trait Remote: Send {
    fn dir_exists(&mut self, path: &str) -> Result<bool, AppError>;
    fn make_dir(&mut self, path: &str) -> Result<(), AppError>;
    /// 不含 `.` 和 `..`，已排序。
    fn list(&mut self, dir: &str) -> Result<Vec<Entry>, AppError>;
    /// 文件不存在是 `Ok(None)`；查不了（断线、没权限）是 `Err`，不能当成不存在。
    fn stat(&mut self, path: &str) -> Result<Option<Stat>, AppError>;
    /// `progress` 收已发字节数，返回 `false` 就是要取消。
    fn put(
        &mut self,
        path: &str,
        src: &mut dyn Read,
        progress: &mut dyn FnMut(u64) -> bool,
    ) -> Result<(), AppError>;
    /// `progress` 收已收字节数，返回 `false` 就是要取消。
    fn get(
        &mut self,
        path: &str,
        dst: &mut dyn Write,
        progress: &mut dyn FnMut(u64) -> bool,
    ) -> Result<(), AppError>;
    fn rename(&mut self, from: &str, to: &str) -> Result<(), AppError>;
    fn remove(&mut self, path: &str) -> Result<(), AppError>;
    /// 只删空目录；连同内容删用 [`remove_tree`]。
    fn remove_dir(&mut self, path: &str) -> Result<(), AppError>;
    /// 实际用的文件名编码，给测试连接的结果看。
    fn encoding_label(&self) -> &'static str;
}

pub enum Connected {
    Ready(Box<dyn Remote>),
    /// 服务器指纹没确认过，或和保存的不一致；带上这次看到的指纹。
    Untrusted(String),
}

pub fn cancelled() -> AppError {
    AppError::input("ftp.cancelled", "已取消")
}

/// 目录下的全部子目录（先父后子，建目录时照这个顺序）和全部文件，路径都是相对 `dir` 的。
#[derive(Debug, Default)]
pub struct Tree {
    pub dirs: Vec<String>,
    pub files: Vec<(String, Entry)>,
}

const MAX_DEPTH: usize = 32;

pub fn walk(r: &mut dyn Remote, dir: &str) -> Result<Tree, AppError> {
    fn go(r: &mut dyn Remote, dir: &str, prefix: &str, out: &mut Tree) -> Result<(), AppError> {
        // 有的 MLSD 服务器把指向目录的链接报成目录，链接指回上级就会无限递归
        if prefix.matches('/').count() >= MAX_DEPTH {
            return Err(AppError::input(
                "ftp.tooDeep",
                format!("目录超过 {MAX_DEPTH} 层，可能是链接绕成了环：{dir}"),
            ));
        }
        for e in r.list(dir)? {
            let rel = if prefix.is_empty() {
                e.name.clone()
            } else {
                format!("{prefix}/{}", e.name)
            };
            if e.is_dir {
                out.dirs.push(rel.clone());
                go(r, &join(dir, &e.name), &rel, out)?;
            } else {
                out.files.push((rel, e));
            }
        }
        Ok(())
    }
    let mut out = Tree::default();
    go(r, dir, "", &mut out)?;
    Ok(out)
}

/// 逐级建目录（如 /patch/2026/1230），已有的跳过。
pub fn ensure_dir(r: &mut dyn Remote, dir: &str) -> Result<(), AppError> {
    let mut path = String::new();
    for part in dir.split('/').filter(|p| !p.is_empty()) {
        path = format!("{path}/{part}");
        if !r.dir_exists(&path)? {
            r.make_dir(&path)?;
        }
    }
    Ok(())
}

/// 连同内容删掉一个目录。先当链接删：有的 MLSD 服务器把指向目录的链接报成目录，直接递归会删到链接目标里的
/// 文件。删文件能删掉 Unix 符号链接，删空目录能删掉 Windows 联接和真的空目录；都不行才是非空的真目录。
pub fn remove_tree(r: &mut dyn Remote, dir: &str) -> Result<(), AppError> {
    if r.remove(dir).is_ok() || r.remove_dir(dir).is_ok() {
        return Ok(());
    }
    for e in r.list(dir)? {
        let path = join(dir, &e.name);
        if e.is_dir {
            remove_tree(r, &path)?;
        } else {
            r.remove(&path)?;
        }
    }
    r.remove_dir(dir)
}

/// 连上并登录；指纹没确认就报错，不连。
pub fn open(s: &FtpServer, password: &str) -> Result<Box<dyn Remote>, AppError> {
    match connect(s, password)? {
        Connected::Ready(r) => Ok(r),
        Connected::Untrusted(_) => Err(untrusted(s)),
    }
}

pub fn untrusted(s: &FtpServer) -> AppError {
    let what = if s.fingerprint.is_some() {
        "服务器指纹和上次确认的不一样（服务器重装过，或连到了冒充的服务器）"
    } else {
        "服务器指纹还没有确认"
    };
    AppError::input("ftp.untrusted", format!("「{}」{what}", s.name))
        .with_hint("到设置 · FTP 环境里编辑它，点「测试连接」核对指纹后信任")
}

pub fn connect(s: &FtpServer, password: &str) -> Result<Connected, AppError> {
    match s.protocol {
        FtpProtocol::Ftp => ftp::connect_plain(s, password),
        FtpProtocol::Ftps => ftp::connect_ftps(s, password),
        FtpProtocol::Sftp => sftp::connect(s, password),
    }
}

fn unreachable(s: &FtpServer, e: impl std::fmt::Display) -> AppError {
    AppError::unavailable(
        "ftp.unreachable",
        format!("连不上「{}」（{}:{}）：{e}", s.name, s.host, s.port),
    )
}

fn login_failed(s: &FtpServer, e: impl std::fmt::Display) -> AppError {
    AppError::input(
        "ftp.login",
        format!("「{}」登录失败，用户名或密码不对：{e}", s.name),
    )
}

fn op_failed(what: &str, path: &str, e: impl std::fmt::Display) -> AppError {
    AppError::data("ftp.remote", format!("{what} {path} 失败：{e}"))
}

fn with_timeouts(stream: TcpStream) -> io::Result<TcpStream> {
    stream.set_read_timeout(Some(IO_TIMEOUT))?;
    stream.set_write_timeout(Some(IO_TIMEOUT))?;
    Ok(stream)
}

fn tcp(s: &FtpServer) -> Result<TcpStream, AppError> {
    let addrs = (s.host.as_str(), s.port)
        .to_socket_addrs()
        .map_err(|e| unreachable(s, e))?;
    let mut last = io::Error::new(io::ErrorKind::NotFound, "解析不出地址");
    for addr in addrs {
        match TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT).and_then(with_timeouts) {
            Ok(stream) => return Ok(stream),
            Err(e) => last = e,
        }
    }
    Err(unreachable(s, last))
}
