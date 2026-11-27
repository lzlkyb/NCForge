//! 语言服务（jdt.ls 0.57）的 JSON-RPC 客户端：分帧编解码、常驻进程、请求超时与崩溃处置。
//!
//! 协议是 LSP 的 `Content-Length: N\r\n\r\n<N 字节 UTF-8 JSON>`。**N 是字节数不是字符数**，
//! 中文注释/诊断文案会让两者不等，按字符算就会把后面的帧全部读错位。
//!
//! 进程策略与 `java_bridge.rs` 一致：读取放独立线程，请求带超时；进程退出时让所有还在等的
//! 请求立刻失败（而不是各自傻等到超时），由上层决定是否重新拉起，本模块不缓存坏状态。
//!
//! initialize 的参数细节来自 M4 复核探针（`docs/NCForge-代码智能-M4-方案设计-20261028.md` 第 1.2 节）：
//! - 必须声明 `extendedClientCapabilities.classFileContentsSupport`，否则跳到 jar 内的类一律 0 命中；
//! - `initializationOptions` 可以嵌套，但其中的 `workspaceFolders` 若出现必须是 URI **字符串**数组；
//! - 必须配 `java.configuration.runtimes`（JavaSE-1.8 → NC 自带 ufjdk）。
//!
//! 纯逻辑模块，不含 tauri 类型（原因见 workspace.rs 头注释）。

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

// ───────────────────────── 分帧 ─────────────────────────

/// 把一条 JSON 消息编码成带头的帧。
pub fn encode_message(msg: &Value) -> Vec<u8> {
    let body = msg.to_string();
    let mut out = format!("Content-Length: {}\r\n\r\n", body.len()).into_bytes();
    out.extend_from_slice(body.as_bytes());
    out
}

/// 流式解码器：喂入任意切分的字节，吐出已经完整的消息。
#[derive(Default)]
pub struct FrameDecoder {
    buf: Vec<u8>,
    /// 被判定为「不是 LSP 帧」而丢掉的片段（只留最近几条）。
    /// 进程异常退出时带进 reason，好判断是不是服务端往 stdout 打了日志。
    noise: Vec<String>,
}

impl FrameDecoder {
    /// 喂入新读到的字节，返回其中凑齐的所有消息。
    ///
    /// **对 stdout 噪声容忍**：jdt.ls / equinox 启动初期往 stdout 打印一行非 LSP 文本
    /// 并不罕见。以前这里直接返回 Err，读取线程 break，整条语言链路当场猝死——
    /// 用户看到的是「补全和跳转突然全没了」，日志里只有一句「消息头里没有 Content-Length」。
    /// 现在把这类片段当噪声丢掉，从下一个 `\r\n\r\n` 继续找。
    ///
    /// 安全性：真正的帧头必然含 `Content-Length` 行。`parse_content_length` 是逐行扫的，
    /// 所以「噪声行 + 换行 + 真帧头」这种粘连也能正确解析，不会误丢整条消息。
    pub fn push(&mut self, bytes: &[u8]) -> Result<Vec<Value>, String> {
        self.buf.extend_from_slice(bytes);
        let mut out = Vec::new();
        while let Some(head_end) = find_subslice(&self.buf, b"\r\n\r\n") {
            let len = match parse_content_length(&self.buf[..head_end]) {
                Ok(n) => n,
                Err(why) => {
                    let text = String::from_utf8_lossy(&self.buf[..head_end]).into_owned();
                    self.note_noise(&text, &why);
                    self.buf.drain(..head_end + 4);
                    continue;
                }
            };
            let start = head_end + 4;
            if self.buf.len() < start + len {
                break; // 正文还没收齐
            }
            let body = self.buf[start..start + len].to_vec();
            self.buf.drain(..start + len);
            match serde_json::from_slice::<Value>(&body) {
                Ok(v) => out.push(v),
                Err(e) => {
                    // 头能解析但正文不是 JSON：同样是噪声（或 Content-Length 被日志行骗了）
                    let text = String::from_utf8_lossy(&body).into_owned();
                    self.note_noise(&text, &format!("正文不是 JSON: {e}"));
                }
            }
        }
        Ok(out)
    }

    fn note_noise(&mut self, text: &str, why: &str) {
        const KEEP: usize = 3;
        let line = text.trim().lines().last().unwrap_or("").trim();
        let line = if line.is_empty() { why } else { line };
        // 截断：日志行可能很长，reason 里塞几百 KB 没有意义
        let short: String = line.chars().take(160).collect();
        self.noise.push(short);
        if self.noise.len() > KEEP {
            self.noise.remove(0);
        }
    }

    /// 取走最近记下的噪声（有就返回并清空）。
    pub fn take_noise(&mut self) -> Option<String> {
        if self.noise.is_empty() {
            None
        } else {
            Some(self.noise.join(" | "))
        }
    }
}

fn find_subslice(hay: &[u8], needle: &[u8]) -> Option<usize> {
    hay.windows(needle.len()).position(|w| w == needle)
}

/// 从头部里取 Content-Length；头名不区分大小写，允许带 `Content-Type` 等其他头。
fn parse_content_length(head: &[u8]) -> Result<usize, String> {
    let text = String::from_utf8_lossy(head);
    for line in text.split("\r\n") {
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        if name.trim().eq_ignore_ascii_case("content-length") {
            return value
                .trim()
                .parse()
                .map_err(|_| format!("Content-Length 不是数字: {value}"));
        }
    }
    Err("消息头里没有 Content-Length".to_string())
}

// ───────────────────────── 路径 ↔ URI ─────────────────────────

/// 本地路径 → `file:///D:/x/y` 形式的 URI。非 ASCII 与空格按字节做百分号编码
/// （NC 工程路径里常有中文）。
pub fn path_to_uri(path: &str) -> String {
    let p = path
        .strip_prefix(r"\\?\")
        .unwrap_or(path)
        .replace(char::from(92), "/");
    let mut out = String::from("file://");
    if !p.starts_with('/') {
        out.push('/');
    }
    for b in p.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' | b'/' | b':' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// `file:///D:/x/y` → `D:\x\y`。不是 file 协议（如 `jdt://`）返回 None。
pub fn uri_to_path(uri: &str) -> Option<String> {
    let raw = uri.strip_prefix("file://")?.as_bytes();
    let mut bytes = Vec::with_capacity(raw.len());
    let mut i = 0;
    while i < raw.len() {
        if raw[i] == b'%' && i + 2 < raw.len() {
            let hex = std::str::from_utf8(&raw[i + 1..i + 3]).ok()?;
            bytes.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            bytes.push(raw[i]);
            i += 1;
        }
    }
    let decoded = String::from_utf8(bytes).ok()?;
    // `/D:/x` → `D:/x`（盘符路径去掉开头的斜杠）
    let trimmed = match decoded.as_bytes() {
        [b'/', d, b':', ..] if d.is_ascii_alphabetic() => &decoded[1..],
        _ => decoded.as_str(),
    };
    let is_drive = matches!(trimmed.as_bytes(), [d, b':', ..] if d.is_ascii_alphabetic());
    Some(if is_drive {
        trimmed.replace('/', &char::from(92).to_string())
    } else {
        trimmed.to_string()
    })
}

// ───────────────────────── 启动与初始化参数 ─────────────────────────

/// jdt.ls 的启动要素。
pub struct JdtlsLaunch<'a> {
    pub java_exe: &'a Path,
    /// jdt.ls 解压目录（含 `plugins/`、`config_win/`）。
    pub ls_dir: &'a Path,
    /// jdt.ls 的工作区数据目录（独立于用户的工作副本，见方案第 3 节）。
    pub data_dir: &'a Path,
    /// jdt.ls 的 OSGi 配置目录（**必须可写**）。不能直接用安装目录里的 `config_win`：
    /// jdt.ls 运行时会往配置目录写缓存，装在 Program Files 之类的位置时没有写权限。
    pub config_dir: &'a Path,
    pub xmx_mb: u32,
    /// `true` = 以**语法服务器**身份启动（`-Dsyntaxserver=true`）。
    ///
    /// 🔴 **生产恒为 `false`**，只给 `tests/syntax_probe.rs` 复现实测用：语法服务器的
    /// `SyntaxProjectsManager.importProjects()` 是空实现（不导入工程），0.57 里实测
    /// `documentSymbol`/`definition` 全空 —— 拿不到任何跨文件跳转。
    /// 详见 `docs/NCForge-GitHub调研-加速方案-2026-11-21.md` §2。
    /// 留着开关是因为它是唯一能解释「为什么不该用它」的可执行证据。
    pub syntax_server: bool,
}

impl JdtlsLaunch<'_> {
    /// 把安装包自带的 `config.ini` 放进可写的配置目录，返回该目录。
    ///
    /// 用启动 jar 的文件名（含版本号）当标记：jdt.ls 升级后版本变了，旧的 OSGi 缓存不能沿用，
    /// 整个目录清掉重来。该目录是工作台自己的数据目录，里面没有 junction，递归删除是安全的。
    /// `config.ini` 每次都覆盖成原件，缓存之类的运行期文件留着。
    fn prepare_config(&self, launcher_name: &str) -> Result<&Path, String> {
        let src = self
            .ls_dir
            .join(if cfg!(windows) {
                "config_win"
            } else {
                "config_linux"
            })
            .join("config.ini");
        let marker = self.config_dir.join(".launcher");
        if std::fs::read_to_string(&marker).ok().as_deref() != Some(launcher_name) {
            let _ = std::fs::remove_dir_all(self.config_dir);
        }
        std::fs::create_dir_all(self.config_dir).map_err(|e| {
            format!(
                "无法创建 jdt.ls 配置目录（{}）: {e}",
                self.config_dir.display()
            )
        })?;
        std::fs::copy(&src, self.config_dir.join("config.ini"))
            .map_err(|e| format!("复制 jdt.ls 的 config.ini 失败（{}）: {e}", src.display()))?;
        std::fs::write(&marker, launcher_name)
            .map_err(|e| format!("写 jdt.ls 配置标记失败: {e}"))?;
        Ok(self.config_dir)
    }

    pub fn command(&self) -> Result<Command, String> {
        let plugins = self.ls_dir.join("plugins");
        // 注意前缀带下划线：同目录还有 `org.eclipse.equinox.launcher.win32...`，不是启动 jar
        let launcher: PathBuf = std::fs::read_dir(&plugins)
            .map_err(|e| {
                format!(
                    "读取 jdt.ls 的 plugins 目录失败（{}）: {e}",
                    plugins.display()
                )
            })?
            .flatten()
            .map(|e| e.path())
            .find(|p| {
                p.file_name().is_some_and(|n| {
                    let n = n.to_string_lossy();
                    n.starts_with("org.eclipse.equinox.launcher_") && n.ends_with(".jar")
                })
            })
            .ok_or_else(|| format!("{} 里没有 equinox launcher jar", plugins.display()))?;
        let launcher_name = launcher
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let config = self.prepare_config(&launcher_name)?;
        let mut cmd = Command::new(self.java_exe);
        cmd.args([
            "-Declipse.application=org.eclipse.jdt.ls.core.id1",
            "-Dosgi.bundles.defaultStartLevel=4",
            "-Declipse.product=org.eclipse.jdt.ls.core.product",
            "-noverify",
            // jar 走 mmap 会占住物理页：任务管理器里看不出来（算在共享工作集），
            // 实际吃内存。NC 现场 `.classpath` 里是 99 个 jar / 7230 条条目，
            // 这几十 MB 是白占的。VS Code Java 扩展给 jdt.ls 也开着这条。
            "-Dsun.zip.disableMemoryMapping=true",
            // 起手就预留一批，避免导入期反复扩容（扩容要整堆拷贝）。
            "-Xms100m",
            // 与 VS Code Java 扩展的推荐值一致：ParallelGC + 放宽 GC 时间目标 +
            // 让自适应尺寸策略更保守。目标是「少停顿、别为省内存频繁收缩堆」——
            // 收缩后下一次分配又要扩回来，反而更慢。
            "-XX:+UseParallelGC",
            "-XX:GCTimeRatio=4",
            "-XX:AdaptiveSizePolicyWeight=90",
        ]);
        // 🔴 必须在 `-jar` 之前：放到 launcher 后面就成了 Equinox 的程序参数，JVM 不认。
        if self.syntax_server {
            cmd.arg("-Dsyntaxserver=true");
        }
        cmd.arg(format!("-Xmx{}m", self.xmx_mb))
            .arg("-jar")
            .arg(launcher)
            .arg("-configuration")
            .arg(config)
            .arg("-data")
            .arg(self.data_dir);
        Ok(cmd)
    }
}

/// 导入阶段要跳过的目录。
///
/// 不排 `.svn` 时索引会卡在 35% 一分钟以上（NC 工作副本每层都有 `.svn`）。
/// 另外三类也一律排掉，理由都不是「可能」而是实测过的量级：
/// - 编译产物 `classes`/`bin`：`.classpath` 里它们是 output，本来不该进源码索引；
/// - `hotwebs`：NC 自带的前端资源目录，动辄上万文件；
/// - `nclogs`/`temp`/`backup`：日志、临时文件、备份，与代码无关。
///
/// 排除只影响「扫描哪些目录」，不影响 `.classpath` 里明确声明的 src。
pub const IMPORT_EXCLUSIONS: &[&str] = &[
    "**/.svn/**",
    "**/.git/**",
    "**/classes/**",
    "**/bin/**",
    "**/hotwebs/**",
    "**/nclogs/**",
    "**/temp/**",
    "**/backup/**",
];

/// 发给 jdt.ls 的 `java.*` 配置（initialize 与 didChangeConfiguration 共用）。
///
/// - `autobuild` 关：红线「禁止 jdt.ls 写用户文件」，也省 CPU；
/// - `format` 开放手动/选区调用：客户端默认关闭保存时格式化，缩进参数来自当前编辑器；
/// - `import.exclusions` 见 [`IMPORT_EXCLUSIONS`]；
/// - `maven`/`gradle` 关：NC 工作副本里没有 pom.xml / build.gradle，但 jdt.ls 会为每个
///   项目做一次构建文件探测（含往上找父目录），几百个模块加起来是一笔纯浪费。
pub fn build_settings(runtime_home: &str, formatter_xml: Option<&str>) -> Value {
    let mut java = json!({
        "configuration": { "runtimes": [{ "name": "JavaSE-1.8", "path": runtime_home, "default": true }] },
        "autobuild": { "enabled": false },
        "format": { "enabled": true },
        "import": {
            "exclusions": IMPORT_EXCLUSIONS,
            "maven": { "enabled": false },
            "gradle": { "enabled": false }
        },
        "errors": { "incompleteClasspath": { "severity": "ignore" } },
        "completion": { "maxResults": 50 }
    });
    // 团队格式化配置：jdt.ls 0.57 认 `java.format.settings.url`（file:// 或 http），
    // profile 留空时取 XML 里的第一个。路径为空串等同于「没配」，别下发一个空 url
    // ——那会让 jdt.ls 每次格式化都尝试读一个不存在的文件。
    if let Some(path) = formatter_xml.map(str::trim).filter(|s| !s.is_empty()) {
        java["format"] = json!({
            "enabled": true,
            "settings": { "url": path_to_uri(path) },
        });
    }
    json!({ "java": java })
}

/// `initialize` 请求的参数。
///
/// 客户端不声明 `workspace.applyEdit`：服务端的代码修复/重命名就不会向我们要写文件
/// （红线：jdt.ls 的修改只能落到编辑器 model，由用户自己保存）。
///
/// `bundles` 是给 jdt.ls 额外装的 OSGi bundle 路径（绝对路径，不是 URI）。
/// 目前只有 java-debug：装上之后它才注册 `vscode.java.startDebugSession`。
/// 传空数组等于不装；目录里没有 jar 时调用方传空即可，别让语言服务跟着起不来。
pub fn build_initialize_params(
    root_path: &str,
    runtime_home: &str,
    process_id: u32,
    bundles: &[String],
    formatter_xml: Option<&str>,
) -> Value {
    let root_uri = path_to_uri(root_path);
    let mut initialization_options = json!({
        "settings": build_settings(runtime_home, formatter_xml),
        "extendedClientCapabilities": { "classFileContentsSupport": true, "progressReportProvider": false }
    });
    if !bundles.is_empty() {
        initialization_options["bundles"] = json!(bundles);
    }
    json!({
        "processId": process_id,
        "rootUri": root_uri,
        "rootPath": root_path,
        "workspaceFolders": [{ "uri": root_uri, "name": "nc-forge" }],
        "capabilities": {
            "textDocument": {
                // snippetSupport 开：jdt.ls 的模板补全（sout / fori…）才会下发。
                // 前端按 insertTextFormat 分派到 Monaco 的 InsertAsSnippet，
                // 不开这个的话 `${1:...}` 只能当纯文本插入（或干脆没有模板补全）。
                "completion": {
                    "contextSupport": true,
                    "completionItem": {
                        "snippetSupport": true,
                        "documentationFormat": ["markdown", "plaintext"],
                        "deprecatedSupport": true,
                        "tagSupport": { "valueSet": [1] },
                        "preselectSupport": true,
                        "insertReplaceSupport": true,
                        "resolveSupport": { "properties": ["documentation", "detail", "additionalTextEdits"] }
                    }
                },
                "hover": { "contentFormat": ["markdown", "plaintext"] },
                "definition": { "linkSupport": false },
                "signatureHelp": {
                    "contextSupport": true,
                    "signatureInformation": {
                        "documentationFormat": ["markdown", "plaintext"],
                        "parameterInformation": { "labelOffsetSupport": true },
                        "activeParameterSupport": true
                    }
                },
                "documentSymbol": { "hierarchicalDocumentSymbolSupport": true },
                "publishDiagnostics": {},
                // 下面四项 jdt.ls 0.57 都有 handler，不声明它就不注册。
                // 声明了但服务端不支持也没副作用（请求会返回空）。
                "foldingRange": { "lineFoldingOnly": false },
                "documentHighlight": {},
                "selectionRange": {},
                "callHierarchy": {},
                // codeActionLiteralSupport 必须给：没有它，jdt.ls 只回 Command，
                // `context.only`（组织导入 / 生成方法）就没法按 kind 过滤。
                "codeAction": {
                    "codeActionLiteralSupport": {
                        "codeActionKind": {
                            "valueSet": [
                                "quickfix",
                                "refactor",
                                "source",
                                "source.organizeImports",
                                "source.overrideMethods",
                                "source.implementMethods"
                            ]
                        }
                    }
                }
            },
            "workspace": {
                "workspaceFolders": true,
                "configuration": true,
                "didChangeConfiguration": { "dynamicRegistration": true },
                // Accept file moves in a preview plan; the client still controls all writes.
                "workspaceEdit": { "documentChanges": true, "resourceOperations": ["create", "rename", "delete"] },
                "applyEdit": false
            }
        },
        "initializationOptions": initialization_options
    })
}

// ───────────────────────── 客户端 ─────────────────────────

/// 服务端主动发来的消息的处理方。
pub trait LspHandler: Send + Sync {
    /// 通知（`textDocument/publishDiagnostics`、`language/status` 等）。在读取线程里调用，别做重活。
    fn on_notification(&self, method: &str, params: Value);
    /// 服务端发来的请求（`client/registerCapability`、`workspace/configuration` 等），返回值作为 result。
    fn on_request(&self, _method: &str, _params: &Value) -> Value {
        Value::Null
    }
    /// 进程退出或协议出错后调用一次（主动 `shutdown` / `kill` 也会触发，由调用方自己区分「意外」）。
    /// 不通知的话上层会一直显示「就绪」，而所有请求都在默默失败。
    fn on_exit(&self, _reason: &str) {}
}

type Pending = Arc<Mutex<HashMap<i64, Sender<Result<Value, String>>>>>;

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

pub struct LspClient {
    _budget: crate::process_budget::Reservation,
    child: Mutex<Child>,
    stdin: Arc<Mutex<ChildStdin>>,
    next_id: AtomicI64,
    pending: Pending,
    alive: Arc<AtomicBool>,
}

fn write_frame(stdin: &Mutex<ChildStdin>, msg: &Value) -> Result<(), String> {
    let mut w = lock(stdin);
    w.write_all(&encode_message(msg))
        .and_then(|()| w.flush())
        .map_err(|e| format!("写入语言服务失败: {e}"))
}

impl LspClient {
    pub(crate) fn memory_pid(&self) -> Option<u32> {
        Some(self.child.try_lock().ok()?.id())
    }

    /// 拉起进程并开始读取。进程的 stderr 丢弃（jdt.ls 的日志量很大且对用户无用）。
    pub fn spawn(cmd: Command, handler: Arc<dyn LspHandler>) -> Result<Self, String> {
        Self::spawn_inner(cmd, handler, None)
    }

    /// 同 `spawn`，但把子进程的 stderr 落到 `log`。
    ///
    /// 为什么需要：jdt.ls 的真实死因（OSGi 配置区解析失败、JVM 参数不认、堆溢出）
    /// 全写在 stderr 和 configuration 目录的 `*.log` 里。丢进 NUL 的结果是
    /// 界面上只剩一句「语言服务进程已退出」，用户和我们都无从下手
    /// （2026-10-30 踩过：jdtls-config 里躺着 4 份 `UnknownHostException: configuration`，
    /// 而应用侧一无所知）。
    pub fn spawn_with_stderr(
        cmd: Command,
        handler: Arc<dyn LspHandler>,
        log: &Path,
    ) -> Result<Self, String> {
        Self::spawn_inner(cmd, handler, Some(log))
    }

    fn spawn_inner(
        mut cmd: Command,
        handler: Arc<dyn LspHandler>,
        log: Option<&Path>,
    ) -> Result<Self, String> {
        let stderr = match log {
            Some(p) => Stdio::from(
                std::fs::File::create(p)
                    .map_err(|e| format!("无法创建语言服务的错误日志（{}）: {e}", p.display()))?,
            ),
            None => Stdio::null(),
        };
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(stderr);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW：不弹控制台窗口
        }
        let heap = cmd
            .get_args()
            .filter_map(|arg| arg.to_str())
            .find_map(|arg| {
                arg.strip_prefix("-Xmx")
                    .and_then(|v| v.strip_suffix('m'))
                    .and_then(|v| v.parse::<u32>().ok())
            })
            .unwrap_or(512);
        let budget = crate::process_budget::Reservation::acquire(heap)?;
        let mut child = cmd.spawn().map_err(|e| format!("无法启动语言服务: {e}"))?;
        let stdin = Arc::new(Mutex::new(
            child.stdin.take().ok_or("无法取得语言服务的输入管道")?,
        ));
        let mut stdout = child.stdout.take().ok_or("无法取得语言服务的输出管道")?;
        let pending: Pending = Arc::default();
        let alive = Arc::new(AtomicBool::new(true));

        let (r_pending, r_alive, r_stdin) = (pending.clone(), alive.clone(), stdin.clone());
        std::thread::spawn(move || {
            let mut decoder = FrameDecoder::default();
            let mut buf = [0u8; 16 * 1024];
            let mut last_noise: Option<String> = None;
            let reason = loop {
                match stdout.read(&mut buf) {
                    Ok(0) => break "语言服务进程已退出".to_string(),
                    Err(e) => break format!("读取语言服务输出失败: {e}"),
                    Ok(n) => match decoder.push(&buf[..n]) {
                        Err(e) => break e,
                        Ok(messages) => {
                            if let Some(noise) = decoder.take_noise() {
                                last_noise = Some(noise);
                            }
                            for m in messages {
                                dispatch(&m, &*handler, &r_pending, &r_stdin);
                            }
                        }
                    },
                }
            };
            // 退出原因带上最后一次 stdout 噪声：出现「进程突然退出」时，
            // 最先要判断的就是「它是不是往 stdout 打了不该打的东西」。
            let reason = match last_noise {
                Some(n) => format!("{reason}（stdout 上有非 LSP 输出：{n}）"),
                None => reason,
            };
            // 先标记不可用再清空等待者：否则新请求可能在清空之后才登记，永远等不到回复
            r_alive.store(false, Ordering::SeqCst);
            for (_, tx) in lock(&r_pending).drain() {
                let _ = tx.send(Err(reason.clone()));
            }
            handler.on_exit(&reason);
        });

        Ok(Self {
            _budget: budget,
            child: Mutex::new(child),
            stdin,
            next_id: AtomicI64::new(1),
            pending,
            alive,
        })
    }

    pub fn is_alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }

    /// 发请求并等回复。超时会向服务端发 `$/cancelRequest`，避免它继续为已放弃的请求算下去。
    pub fn request(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
        if !self.is_alive() {
            return Err("语言服务未在运行".to_string());
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = mpsc::channel();
        lock(&self.pending).insert(id, tx);
        // 登记之后再确认一次：进程若恰好在两步之间退出，读取线程已经清空过等待者了
        if !self.is_alive() {
            lock(&self.pending).remove(&id);
            return Err("语言服务未在运行".to_string());
        }
        if let Err(e) = write_frame(
            &self.stdin,
            &json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }),
        ) {
            lock(&self.pending).remove(&id);
            return Err(e);
        }
        match rx.recv_timeout(timeout) {
            Ok(result) => result,
            Err(RecvTimeoutError::Timeout) => {
                lock(&self.pending).remove(&id);
                let _ = self.notify("$/cancelRequest", json!({ "id": id }));
                Err(format!(
                    "语言服务请求超时（{method}，{:.1} 秒）",
                    timeout.as_secs_f32()
                ))
            }
            Err(RecvTimeoutError::Disconnected) => Err("语言服务进程已退出".to_string()),
        }
    }

    pub fn notify(&self, method: &str, params: Value) -> Result<(), String> {
        if !self.is_alive() {
            return Err("语言服务未在运行".to_string());
        }
        write_frame(
            &self.stdin,
            &json!({ "jsonrpc": "2.0", "method": method, "params": params }),
        )
    }

    /// 礼貌退出：shutdown + exit，等几秒，还不走就杀。
    pub fn shutdown(&self) {
        if self.is_alive() {
            let _ = self.request("shutdown", Value::Null, Duration::from_secs(10));
            let _ = self.notify("exit", Value::Null);
        }
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            if matches!(lock(&self.child).try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        self.kill();
    }

    pub fn kill(&self) {
        // 先同步置位再杀进程：读取线程的 EOF 观察是异步的，而 kill 之后
        // is_alive() 必须立刻为假。否则会出现「进程已死、请求已因写管道失败
        // 快速返回，is_alive() 却还是 true」的窗口（崩溃测试实测踩到过）。
        self.alive.store(false, Ordering::SeqCst);
        let mut child = lock(&self.child);
        let _ = child.kill();
        let _ = child.wait();
    }
}

impl Drop for LspClient {
    /// 兜底：jdt.ls 常驻约 700MB，遗留成孤儿进程代价很大。
    fn drop(&mut self) {
        self.kill();
    }
}

/// 分派读到的一条消息：回复 → 唤醒等待者；服务端请求 → 应答；通知 → 交给处理方。
fn dispatch(m: &Value, handler: &dyn LspHandler, pending: &Pending, stdin: &Mutex<ChildStdin>) {
    let method = m.get("method").and_then(Value::as_str);
    let params = m.get("params").unwrap_or(&Value::Null);
    match (method, m.get("id")) {
        (Some(method), Some(id)) => {
            let result = handler.on_request(method, params);
            let _ = write_frame(
                stdin,
                &json!({ "jsonrpc": "2.0", "id": id, "result": result }),
            );
        }
        (Some(method), None) => handler.on_notification(method, params.clone()),
        (None, Some(id)) => {
            let Some(id) = id.as_i64() else { return };
            let Some(tx) = lock(pending).remove(&id) else {
                return;
            };
            let outcome = match m.get("error") {
                Some(err) => Err(err
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("语言服务返回了错误")
                    .to_string()),
                None => Ok(m.get("result").cloned().unwrap_or(Value::Null)),
            };
            let _ = tx.send(outcome);
        }
        (None, None) => {}
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// 格式化配置只在真配了才下发：空白值必须当成「没配」，
    /// 否则 jdt.ls 每次格式化都去读一个不存在的文件，还是静默失败。
    #[test]
    fn formatter_xml_is_sent_only_when_real() {
        assert!(build_settings(r"C:\jdk", None)["java"]["format"]
            .get("settings")
            .is_none());
        assert!(build_settings(r"C:\jdk", Some("   "))["java"]["format"]
            .get("settings")
            .is_none());

        let settings = build_settings(r"C:\jdk", Some(r"D:\style\team formatter.xml"));
        let url = settings["java"]["format"]["settings"]["url"]
            .as_str()
            .unwrap();
        assert!(url.starts_with("file:///"), "{url}");
        assert!(url.ends_with("team%20formatter.xml"), "空格要转义：{url}");
        assert!(!url.contains('\\'), "url 里不能出现反斜杠：{url}");
        // 换配置不能把 format.enabled 弄丢
        assert_eq!(settings["java"]["format"]["enabled"], true);
    }

    #[test]
    fn frame_length_counts_bytes_not_chars() {
        let msg = json!({ "m": "中文诊断" });
        let frame = encode_message(&msg);
        let text = String::from_utf8(frame.clone()).unwrap();
        let body = text.split("\r\n\r\n").nth(1).unwrap();
        assert!(text.starts_with(&format!("Content-Length: {}\r\n", body.len())));
        assert!(body.len() > body.chars().count());
        assert_eq!(FrameDecoder::default().push(&frame).unwrap(), vec![msg]);
    }

    #[test]
    fn decoder_handles_byte_by_byte_and_glued_frames() {
        let (a, b) = (
            json!({ "id": 1, "result": "甲" }),
            json!({ "method": "x", "params": [1, 2] }),
        );
        let mut all = encode_message(&a);
        all.extend(encode_message(&b));

        // 一次一个字节：任意切分点都不能丢、不能错位
        let mut dec = FrameDecoder::default();
        let mut got = Vec::new();
        for byte in &all {
            got.extend(dec.push(std::slice::from_ref(byte)).unwrap());
        }
        assert_eq!(got, vec![a.clone(), b.clone()]);

        // 两帧粘在一起一次性到达
        assert_eq!(FrameDecoder::default().push(&all).unwrap(), vec![a, b]);
    }

    #[test]
    fn decoder_accepts_case_insensitive_and_extra_headers() {
        let body = br#"{"a":1}"#;
        let mut frame = format!(
            "content-length: {}\r\nContent-Type: application/vscode-jsonrpc; charset=utf-8\r\n\r\n",
            body.len()
        )
        .into_bytes();
        frame.extend_from_slice(body);
        assert_eq!(
            FrameDecoder::default().push(&frame).unwrap(),
            vec![json!({ "a": 1 })]
        );
    }

    #[test]
    fn 非_lsp_输出当噪声丢掉而不是让链路猝死() {
        // 三种曾经会 Err 的输入，现在都必须被吞掉并留着候选：
        // 「头和正文格式不对」→ 丢；「正文不是 JSON」→ 丢。
        // 以前这些直接 Err，读取线程 break，整条语言链路当场死掉——
        // 而 jdt.ls / equinox 启动初期往 stdout 打一行日志并不罕见。
        let mut d = FrameDecoder::default();
        assert!(d.push(b"Foo: 1\r\n\r\n{}").unwrap().is_empty());
        assert!(d.take_noise().is_some(), "噪声要留痕，好在退出原因里带出来");

        let mut d = FrameDecoder::default();
        assert!(d.push(b"Content-Length: abc\r\n\r\n{}").unwrap().is_empty());

        let mut d = FrameDecoder::default();
        assert!(d.push(b"Content-Length: 3\r\n\r\n{x}").unwrap().is_empty());
    }

    #[test]
    fn 噪声之后的正常帧照样能解析() {
        // 关键场景：stdout 先吐一行日志，紧跟一个真正的 LSP 帧。
        // 噪声行会与真帧头粘连成同一个「头」，而 parse_content_length 是逐行扫的，
        // 所以仍然能找到 Content-Length，不能把整条消息误丢。
        let body = br#"{"jsonrpc":"2.0","id":1}"#;
        let mut raw = b"[INFO] starting jdt.ls\r\n  \r\nContent-Length: ".to_vec();
        raw.extend_from_slice(body.len().to_string().as_bytes());
        raw.extend_from_slice(b"\r\n\r\n");
        raw.extend_from_slice(body);
        let mut d = FrameDecoder::default();
        let got = d.push(&raw).unwrap();
        assert_eq!(got, vec![json!({ "jsonrpc": "2.0", "id": 1 })]);
    }

    #[test]
    fn uri_round_trip_with_chinese_and_spaces() {
        let path = r"D:\工程 一\newar\gl\A.java";
        let uri = path_to_uri(path);
        assert!(uri.starts_with("file:///D:/"));
        assert!(!uri.contains(' ') && uri.is_ascii());
        assert_eq!(uri_to_path(&uri).as_deref(), Some(path));
        assert_eq!(path_to_uri(r"\\?\C:\w"), "file:///C:/w");
        assert_eq!(
            uri_to_path("jdt://contents/rt.jar/java.util/List.class"),
            None
        );
        assert_eq!(
            uri_to_path("file:///home/a%20b").as_deref(),
            Some("/home/a b")
        );
    }

    #[test]
    fn initialize_params_follow_probe_findings() {
        let p = build_initialize_params(r"C:\shadow", r"D:\ncc\1909home\ufjdk", 7, &[], None);
        let opts = &p["initializationOptions"];
        // 没有额外 bundle 时不能出现空数组：老版本对未知键虽宽容，但空数组没有任何意义
        assert!(opts.get("bundles").is_none());
        assert_eq!(
            opts["extendedClientCapabilities"]["classFileContentsSupport"],
            true
        );
        assert_eq!(
            opts["settings"]["java"]["configuration"]["runtimes"][0]["path"],
            r"D:\ncc\1909home\ufjdk"
        );
        assert_eq!(opts["settings"]["java"]["autobuild"]["enabled"], false);
        assert_eq!(opts["settings"]["java"]["format"]["enabled"], true);
        assert_eq!(
            opts["settings"]["java"]["import"]["exclusions"][0],
            "**/.svn/**"
        );
        // initializationOptions.workspaceFolders 一旦出现必须是字符串数组；我们干脆不放
        assert!(opts.get("workspaceFolders").is_none());
        // 红线：不声明 applyEdit，服务端就不会让我们写文件
        assert_eq!(p["capabilities"]["workspace"]["applyEdit"], false);
        assert_eq!(p["rootUri"], "file:///C:/shadow");
    }

    #[test]
    fn bundles_are_forwarded_to_initialize() {
        let bundles =
            vec![r"D:\ls\java-debug\com.microsoft.java.debug.plugin-0.32.0.jar".to_string()];
        let p = build_initialize_params(r"C:\shadow", r"D:\ncc\1909home\ufjdk", 7, &bundles, None);
        assert_eq!(p["initializationOptions"]["bundles"], json!(bundles));
    }

    #[test]
    fn handler_is_told_when_the_process_exits() {
        use std::sync::atomic::{AtomicBool, Ordering};
        struct Told(Arc<AtomicBool>);
        impl LspHandler for Told {
            fn on_notification(&self, _m: &str, _p: Value) {}
            fn on_exit(&self, _reason: &str) {
                self.0.store(true, Ordering::SeqCst);
            }
        }
        // 一个马上退出的进程：读取线程读到 EOF 就应该通知处理方
        let cmd = if cfg!(windows) {
            let mut c = Command::new("cmd");
            c.args(["/C", "exit", "0"]);
            c
        } else {
            Command::new("true")
        };
        let told = Arc::new(AtomicBool::new(false));
        let client = LspClient::spawn(cmd, Arc::new(Told(told.clone()))).unwrap();
        for _ in 0..100 {
            if told.load(Ordering::SeqCst) {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(told.load(Ordering::SeqCst), "进程退出后必须调用 on_exit");
        assert!(!client.is_alive());
    }

    #[test]
    fn launch_command_finds_launcher_jar() {
        let dir = std::env::temp_dir().join(format!("nc-forge-lsp-launch-{}", std::process::id()));
        let plugins = dir.join("plugins");
        std::fs::create_dir_all(&plugins).unwrap();
        std::fs::write(
            plugins.join("org.eclipse.equinox.launcher.win32.win32.x86_64_1.jar"),
            b"",
        )
        .unwrap();
        // 非 Windows 平台的生产代码读 config_linux（见 prepare_config 的
        // cfg!(windows) 分支）；只建 config_win 会让 command() 在复制
        // config.ini 时失败、unwrap panic（2026-10-28 macOS CI 实测）。
        let cfg_src = dir.join(if cfg!(windows) {
            "config_win"
        } else {
            "config_linux"
        });
        std::fs::create_dir_all(&cfg_src).unwrap();
        std::fs::write(cfg_src.join("config.ini"), b"osgi.bundles=x").unwrap();
        let cfg = dir.join("cfg");
        let spec = JdtlsLaunch {
            java_exe: Path::new("java"),
            ls_dir: &dir,
            data_dir: Path::new("data"),
            config_dir: &cfg,
            xmx_mb: 1024,
            syntax_server: false,
        };
        assert!(
            spec.command().is_err(),
            "只有 win32 片段 jar 时不能当成启动 jar"
        );
        std::fs::write(
            plugins.join("org.eclipse.equinox.launcher_1.5.800.jar"),
            b"",
        )
        .unwrap();
        let cmd = spec.command().unwrap();
        let args: Vec<String> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert!(args.contains(&"-Xmx1024m".to_string()));
        // 内存相关参数必须都在 `-jar` 之前：放到 launcher 后面就成了 Equinox 的
        // 程序参数，JVM 直接忽略（没有任何报错，只是白写）。
        let jar_at = args.iter().position(|a| a == "-jar").unwrap();
        for flag in [
            "-Xms100m",
            "-XX:+UseParallelGC",
            "-XX:GCTimeRatio=4",
            "-XX:AdaptiveSizePolicyWeight=90",
            "-Dsun.zip.disableMemoryMapping=true",
        ] {
            let at = args
                .iter()
                .position(|a| a == flag)
                .unwrap_or_else(|| panic!("缺 JVM 参数 {flag}"));
            assert!(at < jar_at, "{flag} 必须在 -jar 之前");
        }
        assert!(args
            .iter()
            .any(|a| a.ends_with("org.eclipse.equinox.launcher_1.5.800.jar")));
        // -configuration 指向可写的配置目录，而不是安装目录里的 config_win
        let at = args.iter().position(|a| a == "-configuration").unwrap();
        assert_eq!(Path::new(&args[at + 1]), cfg.as_path());
        assert_eq!(
            std::fs::read(cfg.join("config.ini")).unwrap(),
            b"osgi.bundles=x"
        );

        // 同版本再启动：运行期缓存留着；升级（启动 jar 换了版本号）：整个目录清掉
        std::fs::write(cfg.join("cache.bin"), b"1").unwrap();
        spec.command().unwrap();
        assert!(cfg.join("cache.bin").is_file(), "同版本不能清缓存");
        std::fs::remove_file(plugins.join("org.eclipse.equinox.launcher_1.5.800.jar")).unwrap();
        std::fs::write(
            plugins.join("org.eclipse.equinox.launcher_1.5.900.jar"),
            b"",
        )
        .unwrap();
        spec.command().unwrap();
        assert!(!cfg.join("cache.bin").exists(), "版本变了要清掉旧缓存");
        assert!(cfg.join("config.ini").is_file());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 本机真实 jdt.ls 的目录。可用 `NCFORGE_JDTLS_DIR` 覆盖（比如指向打包用的裁剪版来验证它仍能起）。
    pub(crate) fn test_ls_dir() -> PathBuf {
        std::env::var("NCFORGE_JDTLS_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from(r"D:\AItool\aiwork\nc-workbench-m0\jdtls\ls"))
    }

    // ── 以下用本机真实的 jdt.ls 跑一遍进程层；机器上没有就跳过（CI 没有）。──

    struct Quiet;
    impl LspHandler for Quiet {
        fn on_notification(&self, _method: &str, _params: Value) {}
    }

    fn real_launch(tag: &str) -> Option<(PathBuf, PathBuf, PathBuf)> {
        let java = PathBuf::from(r"D:\ncc\1909home\ufjdk\bin\java.exe");
        let ls = test_ls_dir();
        if !java.is_file() || !ls.join("plugins").is_dir() {
            return None;
        }
        let data = std::env::temp_dir().join(format!("nc-forge-lsp-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        Some((java, ls, data))
    }

    fn start(java: &Path, ls: &Path, data: &Path) -> LspClient {
        let cmd = JdtlsLaunch {
            java_exe: java,
            ls_dir: ls,
            data_dir: data,
            config_dir: &data.with_extension("cfg"),
            xmx_mb: 512,
            syntax_server: false,
        }
        .command()
        .unwrap();
        LspClient::spawn(cmd, Arc::new(Quiet)).unwrap()
    }

    #[test]
    fn real_jdtls_initializes_and_shuts_down() {
        let Some((java, ls, data)) = real_launch("init") else {
            return;
        };
        let client = start(&java, &ls, &data);
        let root = std::env::temp_dir().to_string_lossy().into_owned();
        let res = client
            .request(
                "initialize",
                build_initialize_params(
                    &root,
                    r"D:\ncc\1909home\ufjdk",
                    std::process::id(),
                    &[],
                    None,
                ),
                Duration::from_secs(60),
            )
            .expect("initialize 应成功");
        assert_eq!(res["capabilities"]["definitionProvider"], true);
        client.shutdown();
        assert!(client
            .request(
                "workspace/symbol",
                json!({ "query": "x" }),
                Duration::from_secs(1)
            )
            .is_err());
        let _ = std::fs::remove_dir_all(&data);
    }

    #[test]
    fn real_jdtls_request_times_out_and_crash_fails_pending_fast() {
        let Some((java, ls, data)) = real_launch("crash") else {
            return;
        };
        let client = start(&java, &ls, &data);
        // 刚拉起的 jdt.ls 不可能 1 毫秒内回 initialize：必须是超时错误而不是卡死
        let err = client
            .request(
                "initialize",
                json!({ "processId": null, "rootUri": null, "capabilities": {} }),
                Duration::from_millis(1),
            )
            .unwrap_err();
        assert!(err.contains("超时"), "{err}");
        // 进程被杀后，请求应当立刻失败（而不是等满超时）
        client.kill();
        let started = Instant::now();
        let err = client
            .request(
                "workspace/symbol",
                json!({ "query": "x" }),
                Duration::from_secs(30),
            )
            .unwrap_err();
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "崩溃后请求应当快速失败: {err}"
        );
        assert!(!client.is_alive());
        let _ = std::fs::remove_dir_all(&data);
    }
}
