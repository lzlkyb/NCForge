//! FTP 环境（FTP / FTPS / SFTP 服务器）和同名文件处理方式，存在应用配置的 `ftp_servers` / `ftp_conflict`。
//!
//! 密码用 `svn_cred::secret` 封存在 `password_dpapi`，只在单次命令里解开；回给前端时换成占位。

use std::path::Path;

use serde::{Deserialize, Serialize};

use super::paths::check_suffix;
use crate::app_error::AppError;
use crate::config::{AppConfig, REDACTED};

// @ts-mirror
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FtpProtocol {
    Ftp,
    /// 显式 TLS（AUTH TLS，一般 21 端口）。隐式 FTPS 已是废弃做法，不支持。
    Ftps,
    #[default]
    Sftp,
}

impl FtpProtocol {
    pub fn label(self) -> &'static str {
        match self {
            FtpProtocol::Ftp => "FTP",
            FtpProtocol::Ftps => "FTPS",
            FtpProtocol::Sftp => "SFTP",
        }
    }
}

/// FTP 文件名编码。SFTP 一律 UTF-8，不看这个。
// @ts-mirror
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FtpEncoding {
    /// 服务器 FEAT 里声明了 UTF8 就用 UTF-8，否则 GBK（中文 Windows 上的 FTP 服务常见）。
    #[default]
    Auto,
    Utf8,
    Gbk,
}

// @ts-mirror response
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FtpServer {
    pub id: String,
    pub name: String,
    pub protocol: FtpProtocol,
    pub host: String,
    pub port: u16,
    pub user: String,
    /// 默认目录（打开时远程栏先进入的目录），规整成以 `/` 开头、不带末尾 `/`；服务器根目录就是空串。
    /// 字段名沿用旧版的 `root`，已有配置不用迁移。
    pub root: String,
    /// 本地默认目录：第一次打开这个环境时左栏进入的目录，左栏「默认目录」按钮也回到这里。空串 = 用户目录。
    #[serde(default)]
    pub local_dir: String,
    #[serde(default)]
    pub encoding: FtpEncoding,
    /// 上传文件名后缀模板，如 `_张三_YYYY-MM-DD`：前端按本机时间渲染后插在每个上传文件的扩展名前。空串 = 不改名。
    #[serde(default)]
    pub upload_suffix: String,
    /// 启用今天目录：一键上传传到「默认目录/年-月-日」并显示「今天」按钮；关闭则直接传到默认目录。
    /// 老配置没有这个字段时按开启，保持原来的行为。
    #[serde(default = "enabled")]
    pub today_dir: bool,
    #[serde(default)]
    pub quick_target: FtpQuickTarget,
    /// 密码密文（`svn_cred::secret::seal`）。`None` = 还没设置。
    #[serde(default)]
    pub password_dpapi: Option<String>,
    /// 用户确认过的服务器指纹（SFTP 主机密钥 / FTPS 证书），普通 FTP 没有。
    #[serde(default)]
    pub fingerprint: Option<String>,
}

impl FtpServer {
    /// 默认目录，空串就是服务器根目录 `/`。
    pub fn home(&self) -> &str {
        if self.root.is_empty() {
            "/"
        } else {
            &self.root
        }
    }
}

/// 一键上传（FTP 页上方拖放区）传到哪里。
// @ts-mirror
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FtpQuickTarget {
    /// 默认目录/年-月-日，要启用今天目录。
    #[default]
    Today,
    /// 默认目录。
    Home,
    /// 右栏当前所在的目录。
    Current,
}

/// 上传或下载时目标位置已有同名文件怎么办。
// @ts-mirror
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FtpConflict {
    /// 传之前弹窗逐个选，默认跳过。
    #[default]
    Ask,
    Overwrite,
    Skip,
}

/// FTP 页和设置页看到的配置：密文换成占位，只表示密码「有没有」。
// @ts-mirror response
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FtpConfig {
    pub servers: Vec<FtpServer>,
    pub conflict: FtpConflict,
}

impl FtpConfig {
    pub fn of(cfg: &AppConfig) -> Self {
        let servers = cfg
            .ftp_servers
            .iter()
            .map(|s| FtpServer {
                password_dpapi: s.password_dpapi.as_ref().map(|_| REDACTED.to_string()),
                ..s.clone()
            })
            .collect();
        Self {
            servers,
            conflict: cfg.ftp_conflict,
        }
    }
}

/// 新增或编辑一个 FTP 环境。`id` 为空 = 新增；`password` 为空 = 保留原来的密码。
/// `fingerprint` 是表单里当前信任的指纹（测试连接时用户确认的，或原来保存的）。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FtpServerInput {
    pub id: Option<String>,
    pub name: String,
    pub protocol: FtpProtocol,
    pub host: String,
    pub port: u16,
    pub user: String,
    pub password: Option<String>,
    pub root: String,
    #[serde(default)]
    pub local_dir: String,
    #[serde(default)]
    pub encoding: FtpEncoding,
    #[serde(default)]
    pub upload_suffix: String,
    #[serde(default = "enabled")]
    pub today_dir: bool,
    #[serde(default)]
    pub quick_target: FtpQuickTarget,
    pub fingerprint: Option<String>,
}

fn enabled() -> bool {
    true
}

impl FtpServerInput {
    /// 密码不 trim：首尾空格可能就是密码的一部分。
    pub fn typed_password(&self) -> Option<&str> {
        self.password.as_deref().filter(|s| !s.is_empty())
    }
}

/// 校验并规整输入，得到要保存的配置（`id`、`has_password` 由调用方填）。
pub fn normalize(input: &FtpServerInput, others: &[FtpServer]) -> Result<FtpServer, AppError> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err(AppError::input("ftp.name", "请填写名称，如「生产」"));
    }
    let duplicate = others
        .iter()
        .any(|s| Some(&s.id) != input.id.as_ref() && s.name.trim().eq_ignore_ascii_case(name));
    if duplicate {
        return Err(AppError::input(
            "ftp.name",
            format!("已经有名为「{name}」的 FTP 环境"),
        ));
    }
    let host = input.host.trim();
    if host.is_empty() || host.contains(['/', ' ']) {
        return Err(AppError::input(
            "ftp.host",
            "请填写主机名或 IP，不带 ftp:// 和路径",
        ));
    }
    if input.port == 0 {
        return Err(AppError::input("ftp.port", "端口要在 1~65535 之间"));
    }
    let user = input.user.trim();
    if user.is_empty() {
        return Err(AppError::input("ftp.user", "请填写用户名"));
    }
    let root = input.root.trim().trim_end_matches('/');
    if !root.is_empty() && !root.starts_with('/') {
        return Err(AppError::input(
            "ftp.root",
            "默认目录要以 / 开头，如 /patch",
        ));
    }
    let root = if root.is_empty() {
        String::new()
    } else {
        super::paths::normalize_dir(root)?
    };
    // 不要求目录现在就存在：可能在没插上的 U 盘或网络盘上，打开时左栏会报不存在
    let local_dir = input.local_dir.trim();
    if !local_dir.is_empty() && !Path::new(local_dir).is_absolute() {
        return Err(AppError::input(
            "ftp.localDir",
            "本地默认目录要写完整路径，如 D:\\patch",
        ));
    }
    // 不 trim：后缀里的空格可能是有意的
    check_suffix(&input.upload_suffix)?;
    Ok(FtpServer {
        id: String::new(),
        name: name.to_string(),
        protocol: input.protocol,
        host: host.to_string(),
        port: input.port,
        user: user.to_string(),
        root,
        local_dir: local_dir.to_string(),
        encoding: input.encoding,
        upload_suffix: input.upload_suffix.clone(),
        today_dir: input.today_dir,
        // 今天目录关了就没有「今天」可传，退回默认目录
        quick_target: match input.quick_target {
            FtpQuickTarget::Today if !input.today_dir => FtpQuickTarget::Home,
            t => t,
        },
        password_dpapi: None,
        fingerprint: match input.protocol {
            FtpProtocol::Ftp => None,
            _ => input.fingerprint.clone(),
        },
    })
}

/// 换了协议、主机或端口就是另一台服务器，原来确认的指纹不能沿用。
pub fn same_endpoint(a: &FtpServer, b: &FtpServer) -> bool {
    a.protocol == b.protocol && a.host.eq_ignore_ascii_case(&b.host) && a.port == b.port
}

// 只在原来的账户上复用已保存的密码，换地址或降级为明文 FTP 时要求重新输入。
pub fn check_saved_account(old: &FtpServer, next: &FtpServer) -> Result<(), AppError> {
    if !same_endpoint(old, next) || old.user != next.user {
        return Err(AppError::input(
            "ftp.accountChanged",
            "服务器或用户名已变更，请重新填写密码",
        ));
    }
    Ok(())
}

pub fn find<'a>(cfg: &'a AppConfig, id: &str) -> Result<&'a FtpServer, AppError> {
    cfg.ftp_servers.iter().find(|s| s.id == id).ok_or_else(gone)
}

pub fn gone() -> AppError {
    AppError::input("ftp.serverGone", "这个 FTP 环境已经不存在，请刷新后重选")
}

pub fn new_id() -> String {
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("ftp-{ms:x}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(protocol: FtpProtocol, root: &str) -> FtpServerInput {
        FtpServerInput {
            id: None,
            name: " 生产A ".into(),
            protocol,
            host: " sftp-a.example ".into(),
            port: 22,
            user: " deploy ".into(),
            password: None,
            root: root.into(),
            local_dir: String::new(),
            encoding: FtpEncoding::Auto,
            upload_suffix: String::new(),
            today_dir: true,
            quick_target: FtpQuickTarget::Today,
            fingerprint: Some("SHA256:x".into()),
        }
    }

    #[test]
    fn 规整_去空白_根目录去末尾斜杠_普通_ftp_不存指纹() {
        let s = normalize(&input(FtpProtocol::Sftp, " /patch/ "), &[]).unwrap();
        assert_eq!(
            (
                s.name.as_str(),
                s.host.as_str(),
                s.user.as_str(),
                s.root.as_str()
            ),
            ("生产A", "sftp-a.example", "deploy", "/patch")
        );
        assert_eq!(s.fingerprint.as_deref(), Some("SHA256:x"));
        assert_eq!(s.home(), "/patch");
        let root = normalize(&input(FtpProtocol::Ftp, "/"), &[]).unwrap();
        assert_eq!((root.root.as_str(), root.home()), ("", "/"));
        assert_eq!(root.fingerprint, None);
        let abs = crate::test_support::tmp("ftp-store")
            .to_string_lossy()
            .into_owned();
        let mut i = input(FtpProtocol::Sftp, "");
        i.local_dir = format!(" {abs} ");
        assert_eq!(normalize(&i, &[]).unwrap().local_dir, abs);
        let mut i = input(FtpProtocol::Sftp, "");
        i.today_dir = false;
        assert_eq!(
            normalize(&i, &[]).unwrap().quick_target,
            FtpQuickTarget::Home
        );
    }

    #[test]
    fn 不能把原密码带到另一台服务器或账号() {
        let original = normalize(&input(FtpProtocol::Sftp, "/a"), &[]).unwrap();
        let mut next = original.clone();
        next.root = "/b".into();
        assert!(check_saved_account(&original, &next).is_ok());
        next.host = "another".into();
        assert!(check_saved_account(&original, &next).is_err());
        next.host.clone_from(&original.host);
        next.user = "another".into();
        assert!(check_saved_account(&original, &next).is_err());
    }

    #[test]
    fn 输入不全或不对要报错() {
        let code = |i: FtpServerInput| normalize(&i, &[]).unwrap_err().code;
        assert_eq!(code(input(FtpProtocol::Sftp, "patch")), "ftp.root");
        let mut i = input(FtpProtocol::Sftp, "");
        i.host = "ftp://h".into();
        assert_eq!(code(i), "ftp.host");
        let mut i = input(FtpProtocol::Sftp, "");
        i.port = 0;
        assert_eq!(code(i), "ftp.port");
        let mut i = input(FtpProtocol::Sftp, "");
        i.user = " ".into();
        assert_eq!(code(i), "ftp.user");
        let mut i = input(FtpProtocol::Sftp, "");
        i.local_dir = "patch".into();
        assert_eq!(code(i), "ftp.localDir");
        let mut i = input(FtpProtocol::Sftp, "");
        i.upload_suffix = "_HH:mm".into();
        assert_eq!(code(i), "ftp.badSuffix");
        let others = [FtpServer {
            id: "a".into(),
            name: "生产a".into(),
            ..FtpServer::default()
        }];
        assert_eq!(
            normalize(&input(FtpProtocol::Sftp, ""), &others)
                .unwrap_err()
                .code,
            "ftp.name"
        );
    }

    #[test]
    fn 老配置没有今天目录开关_按开启() {
        let s: FtpServer = serde_json::from_str(
            r#"{"id":"a","name":"n","protocol":"sftp","host":"h","port":22,"user":"u","root":""}"#,
        )
        .unwrap();
        assert!(s.today_dir);
        assert_eq!(s.upload_suffix, "");
    }

    #[test]
    fn 给前端的配置_密文换成占位_没密码仍是空() {
        let mut cfg = AppConfig::default();
        assert!(cfg.ftp_servers.is_empty());
        assert_eq!(cfg.ftp_conflict, FtpConflict::Ask);
        let mut s = normalize(&input(FtpProtocol::Ftps, "/patch"), &[]).unwrap();
        s.id = "ftp-1".into();
        s.password_dpapi = Some("AQAAANCMnd8B".into());
        cfg.ftp_servers = vec![
            s.clone(),
            FtpServer {
                id: "ftp-2".into(),
                ..s
            },
        ];
        cfg.ftp_servers[1].password_dpapi = None;
        cfg.ftp_conflict = FtpConflict::Skip;
        let view = FtpConfig::of(&cfg);
        assert_eq!(view.servers[0].password_dpapi.as_deref(), Some(REDACTED));
        assert_eq!(view.servers[1].password_dpapi, None);
        assert_eq!(view.conflict, FtpConflict::Skip);
        assert_eq!(view.servers[0].root, "/patch");
    }
}
