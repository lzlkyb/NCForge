//! FTP / FTPS：suppaftp 的同步客户端。控制与数据连接都由这里建 TCP，好设读写超时。

use super::*;

/// 被动模式的数据连接也要带超时，否则服务器不回数据时会一直卡住。
fn data_stream(addr: SocketAddr) -> suppaftp::FtpResult<TcpStream> {
    TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT)
        .and_then(with_timeouts)
        .map_err(FtpError::ConnectionError)
}

/// 中文 Windows 上的 FTP 服务常用 GBK 文件名。
#[derive(Debug)]
struct Gbk;

impl suppaftp::Encoding for Gbk {
    fn decode(&self, bytes: &[u8]) -> String {
        encoding_rs::GBK.decode(bytes).0.into_owned()
    }

    fn encode(&self, text: &str) -> io::Result<Vec<u8>> {
        match encoding_rs::GBK.encode(text) {
            (bytes, _, false) => Ok(bytes.into_owned()),
            _ => Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("「{text}」里有 GBK 表示不了的字"),
            )),
        }
    }
}

/// 解析 MLSD 或 LIST（Unix / DOS 风格）的一行。`.`、`..` 和 LIST 开头的 total 行不要；看不懂的返回解析错误。
fn parse_line(line: &str, mlsd: bool) -> Result<Option<Entry>, String> {
    // MLSD 的 cdir/pdir 是当前目录和上级自己，名字可能是完整路径；当成子目录会在递归删除时删到自己头上。
    let lower = line.to_ascii_lowercase();
    if mlsd && (lower.contains("type=cdir") || lower.contains("type=pdir")) {
        return Ok(None);
    }
    if !mlsd && (lower.starts_with("total ") || line.trim().is_empty()) {
        return Ok(None);
    }
    // LIST 只试 Unix 和 DOS 两种：suppaftp 通用解析最后还会按 MLST 试，会把开头的「total 12」当成文件
    let parsed = if mlsd {
        ListParser::parse_mlsd(line)
    } else {
        ListParser::parse_posix(line).or_else(|_| ListParser::parse_dos(line))
    };
    match parsed {
        Ok(f) if matches!(f.name(), "." | "..") || f.name().contains('/') => Ok(None),
        Ok(f) => Ok(Some(Entry {
            name: f.name().to_string(),
            is_dir: f.is_directory(),
            size: f.size() as u64,
            modified: unix_secs(f.modified()),
        })),
        Err(e) => Err(e.to_string()),
    }
}

struct Ftp<T: TlsStream> {
    ftp: ImplFtpStream<T>,
    utf8: bool,
    /// 服务器支持 MLSD 就用它列目录：格式固定，不用猜 LIST 是 Unix 还是 DOS 风格。
    mlsd: bool,
}

impl<T: TlsStream + Send> Ftp<T> {
    fn login(mut ftp: ImplFtpStream<T>, s: &FtpServer, password: &str) -> Result<Self, AppError> {
        ftp.login(s.user.as_str(), password).map_err(|e| match e {
            FtpError::UnexpectedResponse(_) => login_failed(s, e),
            other => unreachable(s, other),
        })?;
        // 服务器在内网 NAT 后面时 PASV 会报内网 IP，改用控制连接的对端地址。
        ftp.set_passive_nat_workaround(true);
        // 默认是 ASCII 模式，会改换行符把 zip 传坏；有些服务器在 ASCII 模式下也不让用 SIZE。
        ftp.transfer_type(FileType::Binary)
            .map_err(|e| op_failed("切换二进制传输", "", e))?;
        let feats: Vec<String> = ftp
            .feat()
            .map(|f| f.into_keys().map(|k| k.to_ascii_uppercase()).collect())
            .unwrap_or_default();
        let has = |k: &str| feats.iter().any(|f| f == k);
        let utf8 = match s.encoding {
            FtpEncoding::Utf8 => true,
            FtpEncoding::Gbk => false,
            FtpEncoding::Auto => has("UTF8"),
        };
        if utf8 {
            // IIS 等要显式打开；不认这条命令的服务器本来就是 UTF-8，失败可以忽略。
            let _ = ftp.opts("UTF8", Some("ON"));
        } else {
            ftp.set_encoding(Gbk);
        }
        Ok(Ftp {
            ftp,
            utf8,
            mlsd: has("MLST"),
        })
    }
}

impl<T: TlsStream + Send> Remote for Ftp<T> {
    fn dir_exists(&mut self, path: &str) -> Result<bool, AppError> {
        match self.ftp.cwd(path) {
            Ok(()) => Ok(true),
            Err(FtpError::UnexpectedResponse(_)) => Ok(false),
            Err(e) => Err(op_failed("查看目录", path, e)),
        }
    }

    fn make_dir(&mut self, path: &str) -> Result<(), AppError> {
        self.ftp
            .mkdir(path)
            .map_err(|e| op_failed("建目录", path, e))
    }

    fn list(&mut self, dir: &str) -> Result<Vec<Entry>, AppError> {
        let fail = |e| op_failed("列目录", dir, e);
        let lines = if self.mlsd {
            self.ftp.mlsd(Some(dir)).map_err(fail)?
        } else {
            // 先进目录再不带参数 LIST：不少服务器把 LIST 的参数当选项解析，路径里有空格就列错。
            self.ftp.cwd(dir).map_err(fail)?;
            self.ftp.list(None).map_err(fail)?
        };
        let mut out = Vec::new();
        let mut odd = None;
        for line in &lines {
            match parse_line(line, self.mlsd) {
                Ok(e) => out.extend(e),
                Err(e) => {
                    log::warn!("看不懂的目录行（{dir}）：{line}（{e}）");
                    odd.get_or_insert(line);
                }
            }
        }
        // 一行都没看懂时不能当成空文件夹显示：用户会以为目录是空的
        if let (true, Some(line)) = (out.is_empty(), odd) {
            return Err(AppError::unavailable(
                "ftp.listFormat",
                format!("看不懂服务器返回的目录列表（{dir}），第一行是：{line}"),
            ));
        }
        sort_entries(&mut out);
        Ok(out)
    }

    fn stat(&mut self, path: &str) -> Result<Option<Stat>, AppError> {
        match self.ftp.size(path) {
            Ok(size) => Ok(Some(Stat {
                size: size as u64,
                modified: self
                    .ftp
                    .mdtm(path)
                    .ok()
                    // MDTM 是 UTC，直接算离 1970 年的秒数
                    .map(|t| {
                        t.duration_since(jiff::civil::datetime(1970, 1, 1, 0, 0, 0, 0))
                            .as_secs()
                    }),
            })),
            Err(FtpError::UnexpectedResponse(r)) if r.status == Status::FileUnavailable => Ok(None),
            Err(e) => Err(op_failed("查看文件", path, e)),
        }
    }

    fn put(
        &mut self,
        path: &str,
        src: &mut dyn Read,
        progress: &mut dyn FnMut(u64) -> bool,
    ) -> Result<(), AppError> {
        let fail = |e: &dyn std::fmt::Display| op_failed("上传", path, e);
        let mut stream = self.ftp.put_with_stream(path).map_err(|e| fail(&e))?;
        let mut buf = vec![0; CHUNK];
        let mut sent = 0;
        loop {
            let n = src.read(&mut buf).map_err(|e| fail(&e))?;
            if n == 0 {
                break;
            }
            stream.write_all(&buf[..n]).map_err(|e| fail(&e))?;
            sent += n as u64;
            if !progress(sent) {
                // ABOR 收尾后控制连接还能用，调用方接着删临时文件。
                let _ = self.ftp.abort(stream);
                return Err(cancelled());
            }
        }
        stream.finish().map_err(|e| fail(&e))
    }

    fn get(
        &mut self,
        path: &str,
        dst: &mut dyn Write,
        progress: &mut dyn FnMut(u64) -> bool,
    ) -> Result<(), AppError> {
        let fail = |e: &dyn std::fmt::Display| op_failed("下载", path, e);
        let mut stream = self.ftp.retr_as_stream(path).map_err(|e| fail(&e))?;
        let mut buf = vec![0; CHUNK];
        let mut got = 0;
        loop {
            let n = stream.read(&mut buf).map_err(|e| fail(&e))?;
            if n == 0 {
                break;
            }
            dst.write_all(&buf[..n]).map_err(|e| fail(&e))?;
            got += n as u64;
            if !progress(got) {
                let _ = self.ftp.abort(stream);
                return Err(cancelled());
            }
        }
        stream.finish().map_err(|e| fail(&e))
    }

    fn rename(&mut self, from: &str, to: &str) -> Result<(), AppError> {
        self.ftp
            .rename(from, to)
            .map_err(|e| op_failed("改名", from, e))
    }

    fn remove(&mut self, path: &str) -> Result<(), AppError> {
        self.ftp.rm(path).map_err(|e| op_failed("删除", path, e))
    }

    fn remove_dir(&mut self, path: &str) -> Result<(), AppError> {
        self.ftp
            .rmdir(path)
            .map_err(|e| op_failed("删除目录", path, e))
    }

    fn encoding_label(&self) -> &'static str {
        if self.utf8 {
            "UTF-8"
        } else {
            "GBK"
        }
    }
}

/// 普通 FTP：明文登录。
pub(super) fn connect_plain(s: &FtpServer, password: &str) -> Result<Connected, AppError> {
    let ftp = suppaftp::FtpStream::connect_with_stream(tcp(s)?)
        .map_err(|e| unreachable(s, e))?
        .passive_stream_builder(data_stream);
    Ok(Connected::Ready(Box::new(Ftp::login(ftp, s, password)?)))
}

pub(super) fn connect_ftps(s: &FtpServer, password: &str) -> Result<Connected, AppError> {
    let provider = rustls::crypto::ring::default_provider();
    let seen = Arc::new(Mutex::new(None));
    let pin = Pin {
        expected: s.fingerprint.clone(),
        seen: seen.clone(),
        algs: provider.signature_verification_algorithms,
    };
    // 显式指定 provider：依赖树里 rustls 同时开了 aws-lc-rs 与 ring，进程级默认不确定。
    // 数据连接用同一份配置，能复用控制连接的 TLS 会话——有些服务器强制要求。
    let config = rustls::ClientConfig::builder_with_provider(Arc::new(provider))
        .with_safe_default_protocol_versions()
        .map_err(|e| AppError::internal("ftp.tls", e.to_string()))?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(pin))
        .with_no_client_auth();
    let plain = suppaftp::RustlsFtpStream::connect_with_stream(tcp(s)?)
        .map_err(|e| unreachable(s, e))?
        .passive_stream_builder(data_stream);
    let secure = plain.into_secure(RustlsConnector::from(Arc::new(config)), &s.host);
    let seen = seen.lock().unwrap_or_else(|e| e.into_inner()).take();
    match (secure, seen) {
        (Ok(ftp), _) => Ok(Connected::Ready(Box::new(Ftp::login(ftp, s, password)?))),
        (Err(_), Some(fp)) if s.fingerprint.as_ref() != Some(&fp) => Ok(Connected::Untrusted(fp)),
        (Err(e), _) => Err(AppError::unavailable(
            "ftp.tls",
            format!(
                "「{}」建立加密连接失败（服务器可能不支持 FTPS）：{e}",
                s.name
            ),
        )),
    }
}

fn fingerprint_of(der: &[u8]) -> String {
    format!(
        "SHA256:{}",
        base64::engine::general_purpose::STANDARD_NO_PAD.encode(Sha256::digest(der))
    )
}

/// 只认用户确认过的证书指纹；不认时记下看到的指纹，给用户确认。
#[derive(Debug)]
struct Pin {
    expected: Option<String>,
    seen: Arc<Mutex<Option<String>>>,
    algs: WebPkiSupportedAlgorithms,
}

impl ServerCertVerifier for Pin {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let fp = fingerprint_of(end_entity);
        let trusted = self.expected.as_ref() == Some(&fp);
        *self.seen.lock().unwrap_or_else(|e| e.into_inner()) = Some(fp);
        if trusted {
            Ok(ServerCertVerified::assertion())
        } else {
            Err(rustls::Error::General("服务器证书未确认".into()))
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(message, cert, dss, &self.algs)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(message, cert, dss, &self.algs)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.algs.supported_schemes()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gbk_编码中文文件名_表示不了的报错() {
        use suppaftp::Encoding;
        let bytes = Gbk.encode("STOR 7691_采购.zip\r\n").unwrap();
        assert_eq!(&bytes[..10], b"STOR 7691_");
        assert_eq!(
            &bytes[10..14],
            [0xB2, 0xC9, 0xB9, 0xBA],
            "「采购」的 GBK 编码"
        );
        assert_eq!(Gbk.decode(&bytes), "STOR 7691_采购.zip\r\n");
        assert!(Gbk.encode("😀.zip").is_err());
    }

    #[test]
    fn 目录行_unix_dos_mlsd_都认_自己和上级不要() {
        let name = |line: &str, mlsd| {
            parse_line(line, mlsd)
                .unwrap()
                .map(|e| (e.name, e.is_dir, e.size))
        };
        assert_eq!(
            name(
                "-rw-r--r--   1 deploy deploy  3145728 Dec 29 10:02 7691_采购 订单.zip",
                false
            ),
            Some(("7691_采购 订单.zip".into(), false, 3145728))
        );
        assert_eq!(
            name(
                "drwxr-xr-x   2 deploy deploy     4096 Dec 29 10:02 旧 版本",
                false
            ),
            Some(("旧 版本".into(), true, 4096))
        );
        assert_eq!(
            name("12-29-26  10:02AM       <DIR>          旧 版本", false),
            Some(("旧 版本".into(), true, 0))
        );
        assert_eq!(
            name("12-29-26  10:02AM              403 readme me.txt", false),
            Some(("readme me.txt".into(), false, 403))
        );
        assert_eq!(
            name("type=file;size=12;modify=20261229100200; a b.zip", true),
            Some(("a b.zip".into(), false, 12))
        );
        assert_eq!(name("type=cdir;modify=20261229100200; /patch", true), None);
        assert_eq!(name("type=pdir;modify=20261229100200; ..", true), None);
        assert_eq!(name("drwxr-xr-x 2 u g 4096 Dec 29 10:02 ..", false), None);
        assert_eq!(name("total 12", false), None);
        assert!(parse_line("不认识的格式 a.zip", false).is_err());
    }

    #[test]
    fn 证书指纹是_sha256_base64() {
        assert_eq!(
            fingerprint_of(b""),
            "SHA256:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU"
        );
    }
}
