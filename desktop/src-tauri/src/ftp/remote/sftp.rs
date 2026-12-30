//! SFTP：russh 只有异步接口，每个连接自带一个单线程运行时，在这个阻塞线程里 `block_on`。

use super::*;

struct HostKey {
    expected: Option<String>,
    seen: Arc<Mutex<Option<String>>>,
}

impl russh::client::Handler for HostKey {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        key: &russh::keys::PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        let fp = key
            .public_key()
            .fingerprint(russh::keys::HashAlg::Sha256)
            .to_string();
        let trusted = self.expected.as_ref() == Some(&fp);
        *self.seen.lock().unwrap_or_else(|e| e.into_inner()) = Some(fp);
        Ok(trusted)
    }
}

struct Sftp {
    sftp: russh_sftp::client::SftpSession,
    _ssh: russh::client::Handle<HostKey>,
    /// 放最后：字段按声明顺序释放，会话要在运行时之前关掉。
    rt: tokio::runtime::Runtime,
}

fn sftp_err(what: &str, path: &str, e: russh_sftp::client::error::Error) -> AppError {
    op_failed(what, path, e)
}

fn is_missing(e: &russh_sftp::client::error::Error) -> bool {
    matches!(e, russh_sftp::client::error::Error::Status(s)
        if s.status_code == russh_sftp::protocol::StatusCode::NoSuchFile)
}

pub(super) fn connect(s: &FtpServer, password: &str) -> Result<Connected, AppError> {
    Sftp::connect(s, password)
}

impl Sftp {
    fn connect(s: &FtpServer, password: &str) -> Result<Connected, AppError> {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| AppError::internal("ftp.runtime", e.to_string()))?;
        let seen = Arc::new(Mutex::new(None));
        let handler = HostKey {
            expected: s.fingerprint.clone(),
            seen: seen.clone(),
        };
        let mut config = russh::client::Config::default();
        config.inactivity_timeout = Some(IO_TIMEOUT);
        let config = Arc::new(config);
        let result = rt.block_on(async {
            let addr = (s.host.as_str(), s.port);
            let mut ssh = tokio::time::timeout(
                CONNECT_TIMEOUT,
                russh::client::connect(config, addr, handler),
            )
            .await
            .map_err(|_| unreachable(s, "连接超时"))?
            .map_err(|e| unreachable(s, e))?;
            let auth = ssh
                .authenticate_password(s.user.as_str(), password)
                .await
                .map_err(|e| unreachable(s, e))?;
            if !auth.success() {
                return Err(login_failed(s, "服务器拒绝了密码登录"));
            }
            let channel = ssh
                .channel_open_session()
                .await
                .map_err(|e| unreachable(s, e))?;
            channel
                .request_subsystem(true, "sftp")
                .await
                .map_err(|e| unreachable(s, e))?;
            let sftp = russh_sftp::client::SftpSession::new(channel.into_stream())
                .await
                .map_err(|e| unreachable(s, format!("服务器没有开 SFTP：{e}")))?;
            sftp.set_timeout(IO_TIMEOUT.as_secs());
            Ok((ssh, sftp))
        });
        let seen = seen.lock().unwrap_or_else(|e| e.into_inner()).take();
        match (result, seen) {
            (Ok((ssh, sftp)), _) => Ok(Connected::Ready(Box::new(Sftp {
                sftp,
                _ssh: ssh,
                rt,
            }))),
            (Err(_), Some(fp)) if s.fingerprint.as_ref() != Some(&fp) => {
                Ok(Connected::Untrusted(fp))
            }
            (Err(e), _) => Err(e),
        }
    }
}

impl Remote for Sftp {
    fn dir_exists(&mut self, path: &str) -> Result<bool, AppError> {
        match self.rt.block_on(self.sftp.metadata(path)) {
            Ok(m) => Ok(m.is_dir()),
            Err(e) if is_missing(&e) => Ok(false),
            Err(e) => Err(sftp_err("查看目录", path, e)),
        }
    }

    fn make_dir(&mut self, path: &str) -> Result<(), AppError> {
        self.rt
            .block_on(self.sftp.create_dir(path))
            .map_err(|e| sftp_err("建目录", path, e))
    }

    fn list(&mut self, dir: &str) -> Result<Vec<Entry>, AppError> {
        let entries = self
            .rt
            .block_on(self.sftp.read_dir(dir))
            .map_err(|e| sftp_err("列目录", dir, e))?;
        // READDIR 给的是不跟链接的属性，符号链接不会被当成目录。
        let mut out: Vec<Entry> = entries
            .map(|e| {
                let m = e.metadata();
                Entry {
                    name: e.file_name().to_string(),
                    is_dir: m.is_dir(),
                    size: m.size.unwrap_or(0),
                    modified: m.mtime.map(i64::from),
                }
            })
            .filter(|e| !e.name.contains('/'))
            .collect();
        sort_entries(&mut out);
        Ok(out)
    }

    fn stat(&mut self, path: &str) -> Result<Option<Stat>, AppError> {
        match self.rt.block_on(self.sftp.metadata(path)) {
            Ok(m) => Ok(Some(Stat {
                size: m.size.unwrap_or(0),
                modified: m.mtime.map(i64::from),
            })),
            Err(e) if is_missing(&e) => Ok(None),
            Err(e) => Err(sftp_err("查看文件", path, e)),
        }
    }

    fn put(
        &mut self,
        path: &str,
        src: &mut dyn Read,
        progress: &mut dyn FnMut(u64) -> bool,
    ) -> Result<(), AppError> {
        use tokio::io::AsyncWriteExt;
        let sftp = &self.sftp;
        self.rt.block_on(async {
            let fail = |e: &dyn std::fmt::Display| op_failed("上传", path, e);
            let mut file = sftp.create(path).await.map_err(|e| fail(&e))?;
            let mut buf = vec![0; CHUNK];
            let mut sent = 0;
            loop {
                let n = src.read(&mut buf).map_err(|e| fail(&e))?;
                if n == 0 {
                    break;
                }
                tokio::time::timeout(IO_TIMEOUT, file.write_all(&buf[..n]))
                    .await
                    .map_err(|_| fail(&"服务器 60 秒没有响应"))?
                    .map_err(|e| fail(&e))?;
                sent += n as u64;
                if !progress(sent) {
                    let _ = file.shutdown().await;
                    return Err(cancelled());
                }
            }
            file.shutdown().await.map_err(|e| fail(&e))
        })
    }

    fn get(
        &mut self,
        path: &str,
        dst: &mut dyn Write,
        progress: &mut dyn FnMut(u64) -> bool,
    ) -> Result<(), AppError> {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let sftp = &self.sftp;
        self.rt.block_on(async {
            let fail = |e: &dyn std::fmt::Display| op_failed("下载", path, e);
            let mut file = sftp.open(path).await.map_err(|e| fail(&e))?;
            let mut buf = vec![0; CHUNK];
            let mut got = 0;
            loop {
                let n = tokio::time::timeout(IO_TIMEOUT, file.read(&mut buf))
                    .await
                    .map_err(|_| fail(&"服务器 60 秒没有响应"))?
                    .map_err(|e| fail(&e))?;
                // 读完或取消都要显式关掉远程句柄：只靠 drop 关不及时，Windows 上的服务端会因此不让改名、删除所在目录
                if n == 0 {
                    return file.shutdown().await.map_err(|e| fail(&e));
                }
                dst.write_all(&buf[..n]).map_err(|e| fail(&e))?;
                got += n as u64;
                if !progress(got) {
                    let _ = file.shutdown().await;
                    return Err(cancelled());
                }
            }
        })
    }

    fn rename(&mut self, from: &str, to: &str) -> Result<(), AppError> {
        self.rt
            .block_on(self.sftp.rename(from, to))
            .map_err(|e| sftp_err("改名", from, e))
    }

    fn remove(&mut self, path: &str) -> Result<(), AppError> {
        self.rt
            .block_on(self.sftp.remove_file(path))
            .map_err(|e| sftp_err("删除", path, e))
    }

    fn remove_dir(&mut self, path: &str) -> Result<(), AppError> {
        self.rt
            .block_on(self.sftp.remove_dir(path))
            .map_err(|e| sftp_err("删除目录", path, e))
    }

    fn encoding_label(&self) -> &'static str {
        "UTF-8"
    }
}
