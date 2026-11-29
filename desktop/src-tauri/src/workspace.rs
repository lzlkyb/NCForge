//! 工作区文件访问：列目录、读写文本文件（保留原编码与换行）。
//!
//! 纯逻辑模块，**不含 tauri 类型**：本机给 tauri 开 test feature 会让测试二进制
//! 启动即挂（缺 ProcessPrng 导出），所以可测试的逻辑一律放这里，命令层只做转发。
//!
//! 编码规则（M0 实测 13778 个源文件）：
//! - 合法 UTF-8 且含非 ASCII（或带 BOM）→ UTF-8；
//! - 非法 UTF-8 → GBK；
//! - 纯 ASCII → GBK（NC 源码惯例，之后敲进中文也按 GBK 存）。
//!
//! 换行：前端编辑器只接触 `\n`；读时把 CRLF 归一，写时按原换行还原。
//! 混合换行 / 孤立 CR 的文件标 `MIXED`：保存会改动全部行尾（SVN 里是整文件 diff），
//! 所以写入时拒绝，必须由前端显式选择统一成 LF 或 CRLF 才允许。

use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use encoding_rs::GBK;
use serde::{Deserialize, Serialize};

/// 目录树里不展示的目录：版本库元数据 + 工具链自己的元数据目录。
///
/// `.settings` / `.nc-compile` 这类在 NC 工程根各占一行，而根下本来就有 60 来个
/// 模块目录（2026-11-03 实测 newar 根 71 个可见条目，其中 6 个是这类元数据）。
/// 隐藏的是**显示**，不是可访问性：`fs_read_file` 仍能打开里面的文件。
///
/// `.ncforge` 是本工具自己的工程级数据（启动配置 `launches.json` 等，
/// 见 `launch_config::config_path`）：与 `.settings` 同理，用户不需要在树里
/// 编辑它，但它是普通文件，SVN 提交、外部 diff 都照旧看得见。
const HIDDEN_DIRS: [&str; 6] = [
    ".svn",
    ".git",
    ".settings",
    ".nc-compile",
    ".externalToolBuilders",
    ".ncforge",
];

/// 目录树里不展示的文件：Eclipse / NC 的工程描述文件。
///
/// 它们由工具自己维护（`.classpath` 还是编译侧唯一真源，见 `eclipse_cp`），
/// 在编辑器里手改只会把工程改坏。
const HIDDEN_FILES: [&str; 4] = [".project", ".classpath", ".dependency", ".module_prj"];

/// 这个名字要不要在树里隐藏。
///
/// 按目录/文件分开判断而不是只看名字：`.classpath` 是文件、`.settings` 是目录，
/// 混在一张表里遇到同名异类会误伤。Windows 文件名不区分大小写，比对也不区分。
fn is_hidden_entry(name: &str, is_dir: bool) -> bool {
    let table: &[&str] = if is_dir { &HIDDEN_DIRS } else { &HIDDEN_FILES };
    table.iter().any(|h| name.eq_ignore_ascii_case(h))
}

/// 单文件大小上限：再大的文本不适合塞进编辑器。
///
/// 也是「全部替换」的产物体积判据：替换把文件撑到编辑器自己都打不开的大小
/// 就没有意义了（那种「替换」实质是内容生成），见 `search::replace_in_file`。
pub const MAX_FILE_BYTES: u64 = 10 * 1024 * 1024;

/// 读到 NUL 字节时 `read_text_file` 返回的错误文案。
///
/// 单独提成常量 + 判定函数，是为了让「全部替换」把这类失败归到**主动跳过**
/// （`skipped_unsafe`）而不是错误：NC 工程里总有几百个扩展名不在二进制名单上、
/// 内容却含 NUL 的文件，它们会把 20 条错误名额占满，把真正的权限/占用错误
/// 挤到看不到的地方。
pub const BINARY_FILE_ERROR: &str = "疑似二进制文件，不按文本打开";

/// 这条读文件失败是不是「疑似二进制」。文案匹配而非错误码——本模块的错误
/// 都是 `String`，引入错误码要改动所有调用方，收益不抵改动面。
pub fn is_binary_read_error(err: &str) -> bool {
    err.contains(BINARY_FILE_ERROR)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirItem {
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum TextEncoding {
    #[serde(rename = "UTF-8")]
    Utf8,
    #[serde(rename = "GBK")]
    Gbk,
    #[serde(rename = "UTF-16LE")]
    Utf16Le,
    #[serde(rename = "UTF-16BE")]
    Utf16Be,
}

impl TextEncoding {
    pub fn label(self) -> &'static str {
        match self {
            Self::Utf8 => "UTF-8",
            Self::Gbk => "GBK",
            Self::Utf16Le => "UTF-16LE",
            Self::Utf16Be => "UTF-16BE",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Eol {
    #[serde(rename = "LF")]
    Lf,
    #[serde(rename = "CRLF")]
    Crlf,
    #[serde(rename = "MIXED")]
    Mixed,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    /// 给编辑器的文本：非 MIXED 时只含 `\n`；MIXED 时保持原样（前端只读展示）。
    pub text: String,
    pub encoding: TextEncoding,
    pub has_bom: bool,
    pub eol: Eol,
    /// 按检测出的编码/换行重新编码能否得到与磁盘逐字节相同的内容。
    /// 为 false 说明含无法无损往返的字符，保存会改动原文件，前端应只读。
    pub lossless: bool,
    pub size: u64,
    pub mtime_ms: u64,
}

/// 列出目录：目录在前，其余按名字（不分大小写）排序；
/// 跳过版本库目录与工程元数据（见 `HIDDEN_DIRS` / `HIDDEN_FILES`）。
pub fn list_dir(dir: &Path) -> Result<Vec<DirItem>, String> {
    let rd = std::fs::read_dir(dir).map_err(|e| format!("读取目录失败: {e}"))?;
    let mut items = Vec::new();
    for entry in rd {
        let Ok(entry) = entry else { continue };
        let name = entry.file_name().to_string_lossy().into_owned();
        let Ok(md) = entry.metadata() else { continue };
        if is_hidden_entry(&name, md.is_dir()) {
            continue;
        }
        items.push(DirItem {
            name,
            is_dir: md.is_dir(),
            size: md.len(),
        });
    }
    items.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(items)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageDir {
    pub relative: String,
    pub is_package: bool,
}

fn package_segment(name: &str) -> bool {
    let mut chars = name.chars();
    chars
        .next()
        .is_some_and(|c| c.is_alphabetic() || c == '_' || c == '$')
        && chars.all(|c| c.is_alphanumeric() || c == '_' || c == '$')
}

/// Only index directory names and file presence. Individual package files are read on expansion.
pub fn package_dirs(root: &Path) -> Result<Vec<PackageDir>, String> {
    const MAX_DIRS: usize = 12_000;
    let mut pending = vec![root.to_path_buf()];
    let mut seen = 0;
    let mut out = Vec::new();
    while let Some(dir) = pending.pop() {
        seen += 1;
        if seen > MAX_DIRS {
            return Err("源码根的目录数量超过包视图上限".into());
        }
        let relative = |path: &Path| {
            path.strip_prefix(root)
                .unwrap_or(path)
                .to_string_lossy()
                .into_owned()
        };
        let mut has_files = false;
        let mut has_dirs = false;
        for entry in std::fs::read_dir(&dir).map_err(|e| format!("读取源码目录失败：{e}"))?
        {
            let entry = entry.map_err(|e| format!("读取源码目录项失败：{e}"))?;
            let kind = entry
                .file_type()
                .map_err(|e| format!("检查源码目录项失败：{e}"))?;
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if is_hidden_entry(&name, kind.is_dir()) {
                continue;
            }
            if kind.is_dir() {
                has_dirs = true;
                if package_segment(&name) && !kind.is_symlink() {
                    pending.push(entry.path());
                } else {
                    out.push(PackageDir {
                        relative: relative(&entry.path()),
                        is_package: false,
                    });
                }
            } else {
                has_files = true;
            }
        }
        // Keep an empty package visible so a newly created package can receive its first file.
        if dir != root && (has_files || !has_dirs) {
            out.push(PackageDir {
                relative: relative(&dir),
                is_package: true,
            });
        }
    }
    out.sort_by_cached_key(|entry| entry.relative.to_lowercase().replace(['/', '\\'], "."));
    Ok(out)
}

// ---------------------------------------------------------------------------
// 文件树操作：新建 / 重命名 / 删除
//
// 和读写一样，这一层只管「路径已经过白名单校验」之后的事；越界判断在
// `security::path::resolve_safe_path` 里做，命令层转发前完成。
// ---------------------------------------------------------------------------

/// Windows 文件名里不允许出现的字符。
const BAD_NAME_CHARS: [char; 9] = ['\\', '/', ':', '*', '?', '"', '<', '>', '|'];

/// Windows 保留设备名。注意 `CON.java` 这种带扩展名的同样建不出来，所以只比对第一个点之前的部分。
const RESERVED_NAMES: [&str; 22] = [
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// 统计目录文件数的上限：再多数下去也没有意义（删除确认只要个量级）。
const COUNT_FILES_CAP: u64 = 20000;

/// 新建的条目类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NewEntryKind {
    File,
    Dir,
}

/// 校验一个条目名（不含路径分隔符）。
///
/// 前端有一份同样的规则做即时反馈，后端仍要拦一遍：名字最终落盘，
/// 绕过界面直接调命令也应该被拒绝。错误文案直接给用户看，所以要能读懂。
pub fn validate_entry_name(name: &str) -> Result<(), String> {
    if name.trim().is_empty() {
        return Err("名字不能为空".to_string());
    }
    if name.trim() != name {
        return Err("名字首尾不能有空格".to_string());
    }
    if let Some(c) = name.chars().find(|c| BAD_NAME_CHARS.contains(c)) {
        return Err(format!("名字不能包含 {c}（\\ / : * ? \" < > |）"));
    }
    if name.chars().any(char::is_control) {
        return Err("名字不能包含控制字符".to_string());
    }
    if name.ends_with('.') {
        return Err("名字不能以点结尾".to_string());
    }
    if name.chars().count() > 120 {
        return Err("名字太长".to_string());
    }
    let stem = name.split('.').next().unwrap_or(name);
    if RESERVED_NAMES.iter().any(|r| r.eq_ignore_ascii_case(stem)) {
        return Err(format!("{stem} 是 Windows 保留名，不能用作文件名"));
    }
    Ok(())
}

/// 在 `parent` 下新建空文件或文件夹，返回新条目的路径。
pub fn create_entry(parent: &Path, name: &str, kind: NewEntryKind) -> Result<PathBuf, String> {
    validate_entry_name(name)?;
    if !parent.is_dir() {
        return Err(format!("目录不存在：{}", parent.display()));
    }
    let target = parent.join(name);
    if target.exists() {
        return Err("已存在同名文件或文件夹".to_string());
    }
    match kind {
        // create_new：万一别处刚好同时建了同名文件，也不会被覆盖
        NewEntryKind::File => {
            std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&target)
                .map_err(|e| format!("新建文件失败：{e}"))?;
        }
        NewEntryKind::Dir => {
            std::fs::create_dir(&target).map_err(|e| format!("新建文件夹失败：{e}"))?;
        }
    }
    Ok(target)
}

/// 同 [`create_entry`]，但新建的是普通类名的 `.java` 时写入骨架（包名、类/接口声明，换行符跟随同目录）。
/// 其它文件仍是空文件。骨架只含 ASCII，不会用错编码。
pub fn create_entry_templated(
    parent: &Path,
    name: &str,
    kind: NewEntryKind,
) -> Result<PathBuf, String> {
    let target = create_entry(parent, name, kind)?;
    if kind == NewEntryKind::File {
        if let Some(text) = crate::file_template::skeleton_for_new_file(parent, name) {
            if let Err(e) = std::fs::write(&target, text) {
                // 写不进去就把刚建的空文件收回，不留半成品
                let _ = std::fs::remove_file(&target);
                return Err(format!("写入文件骨架失败：{e}"));
            }
        }
    }
    Ok(target)
}

/// 「新建 Java 类型」：按种类写入骨架（名字不带 `.java`），返回新文件路径。
/// 预览里报错的（名字非法、已有同名）一律拒绝；写失败时收回刚建的空文件。
pub fn create_java_type(
    parent: &Path,
    name: &str,
    kind: crate::file_template::JavaKind,
) -> Result<PathBuf, String> {
    create_java_type_with_header(parent, name, kind, None)
}

pub fn create_java_type_with_header(
    parent: &Path,
    name: &str,
    kind: crate::file_template::JavaKind,
    header: Option<&str>,
) -> Result<PathBuf, String> {
    let pv = crate::file_template::preview_with_header(parent, name, kind, header);
    if let Some(e) = pv.error {
        return Err(e);
    }
    let target = create_entry(parent, &pv.file_name, NewEntryKind::File)?;
    if let Err(e) = std::fs::write(&target, pv.text) {
        let _ = std::fs::remove_file(&target);
        return Err(format!("写入文件失败：{e}"));
    }
    Ok(target)
}

/// 两个路径是否指向同一个实体。Windows 上只改大小写时新旧路径是同一文件，需要特判。
fn is_same_path(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(x), Ok(y)) => x == y,
        _ => false,
    }
}

/// 重命名（同目录内改名），返回新路径。
pub fn rename_entry(old: &Path, new_name: &str) -> Result<PathBuf, String> {
    validate_entry_name(new_name)?;
    let parent = old
        .parent()
        .ok_or_else(|| "无法重命名工作区根目录".to_string())?;
    let target = parent.join(new_name);
    if target == old {
        return Ok(target);
    }
    if target.exists() {
        if !is_same_path(old, &target) {
            return Err("已存在同名文件或文件夹".to_string());
        }
        // 只改大小写：Windows 不允许一步 rename 到「同名但大小写不同」的路径，
        // 先落到一个中转名，再改成目标名。
        // 中转名用 tempfile 的随机名，避免同进程并发重命名撞到同一个 pid 名（P1-5）。
        // old 可能是目录，rename 的目标必须不存在：建临时文件取到唯一名后立即删掉，
        // 落盘前再确认这个名字没被别人占用，绝不覆盖别人的文件。
        let tmp = {
            let probe = tempfile::Builder::new()
                .prefix(".ncforge-renaming-")
                .suffix(".tmp")
                .tempfile_in(parent)
                .map_err(|e| format!("重命名失败：{e}"))?;
            let path = probe.path().to_path_buf();
            drop(probe);
            path
        };
        if std::fs::symlink_metadata(&tmp).is_ok() {
            return Err("重命名失败：中转名被占用，请重试".to_string());
        }
        std::fs::rename(old, &tmp).map_err(|e| format!("重命名失败：{e}"))?;
        if let Err(e) = std::fs::rename(&tmp, &target) {
            // 只把本次移走的 tmp 搬回 old；若 old 已被别人重建，不覆盖它（P1-5）。
            if std::fs::symlink_metadata(old).is_err() {
                let _ = std::fs::rename(&tmp, old);
            }
            return Err(format!("重命名失败：{e}"));
        }
        return Ok(target);
    }
    std::fs::rename(old, &target).map_err(|e| format!("重命名失败：{e}"))?;
    Ok(target)
}

/// 删除文件或文件夹。文件夹必须显式带 `recursive`（前端会先问一次并报出文件数）。
pub fn delete_entry(path: &Path, recursive: bool) -> Result<(), String> {
    // symlink_metadata：符号链接按「文件」删，不跟进去删目标
    let md = std::fs::symlink_metadata(path).map_err(|e| format!("找不到要删除的条目：{e}"))?;
    if md.is_dir() {
        if !recursive {
            return Err("这是文件夹，需要确认递归删除".to_string());
        }
        std::fs::remove_dir_all(path).map_err(|e| format!("删除文件夹失败：{e}"))?;
    } else {
        std::fs::remove_file(path).map_err(|e| format!("删除文件失败：{e}"))?;
    }
    Ok(())
}

/// 数一个目录下有多少个文件（递归，跳过 `.svn` / `.git`），删除确认弹窗用。
/// 到 `COUNT_FILES_CAP` 就停——用户要的是「大概多少个」，不是精确值。
pub fn count_files(dir: &Path) -> u64 {
    fn walk(dir: &Path, acc: &mut u64) {
        if *acc >= COUNT_FILES_CAP {
            return;
        }
        let Ok(rd) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in rd.flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            let Ok(md) = entry.metadata() else { continue };
            if md.is_dir() {
                if HIDDEN_DIRS.contains(&name.as_ref()) {
                    continue;
                }
                walk(&entry.path(), acc);
            } else {
                *acc += 1;
            }
        }
    }
    let mut acc = 0;
    walk(dir, &mut acc);
    // 触顶时多给 1：让界面能区分「正好两万个」和「远远不止」——
    // 否则删除确认里那句「共 20000 个文件」在超大目录上是句假话。
    if acc >= COUNT_FILES_CAP {
        COUNT_FILES_CAP + 1
    } else {
        acc
    }
}

fn mtime_ms(path: &Path) -> Result<u64, String> {
    let md = std::fs::metadata(path).map_err(|e| format!("读取文件信息失败: {e}"))?;
    let modified = md
        .modified()
        .map_err(|e| format!("读取修改时间失败: {e}"))?;
    let ms = modified
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    Ok(ms as u64)
}

/// 统计换行形态。孤立 CR、或 CRLF 与孤立 LF 并存都算 MIXED；没有任何换行按 CRLF（Windows 工程惯例）。
fn detect_eol(bytes: &[u8]) -> Eol {
    let (mut crlf, mut lone_lf, mut lone_cr) = (0usize, 0usize, 0usize);
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\r' if bytes.get(i + 1) == Some(&b'\n') => {
                crlf += 1;
                i += 1;
            }
            b'\r' => lone_cr += 1,
            b'\n' => lone_lf += 1,
            _ => {}
        }
        i += 1;
    }
    if lone_cr > 0 || (crlf > 0 && lone_lf > 0) {
        Eol::Mixed
    } else if lone_lf > 0 {
        Eol::Lf
    } else {
        Eol::Crlf
    }
}

/// 按 UTF-8 严格解码**成功**时，进一步分辨「真 UTF-8」与「GBK 恰好能按 UTF-8 解开」。
///
/// 🔴 为什么不能解成功就信（2026-11-10 用户实景：GBK 文件里的中文注释搜不到）：
/// GBK 尾字节覆盖 0x40-0xFE，其中 0x80-0xBF 正是 UTF-8 的续字节区间。于是
/// **尾字节落在 0x80-0xBF 的 GBK 汉字，其「首字节 + 尾字节」恰好构成合法 UTF-8
/// 双字节序列**。实测（CP936，逐个核过字节）落在巧合区的词：
/// - 凭证 `C6BE D6A4` → 解成 `U+01BE U+05A4`（拉丁扩展 + 希伯来）
/// - 状态 `D7B4 CCAC` → 解成 `U+05F4 U+032C`
/// - 摘要 `D5AA D2AA` → 解成 `U+056A U+04AA`
/// - 同 `CDAC` → 解成 `U+036C`
///
/// 这些词按 UTF-8 解一个汉字都不剩，整个文件被判成 UTF-8 ⇒ 中文注释变乱码，
/// 搜索页面搜中文永远 0 命中（而 `客户档案` `BFCD BBA7 B5B5 B0B8`、`接口` `BDD3 BFDA`
/// 这类含首字节 <0xC2 的字的文件反而会 UTF-8 解失败、正确落到 GBK 分支——
/// 所以 bug 表现成「有的中文能搜、有的不能」）。
///
/// 判据是**前导字节与续字节的数量比**，不做第二次解码（搜索路径每文件都调，要零成本）：
/// - 真 UTF-8 中文：每字 1 前导 + 2 续 ⇒ 比例约 2.0；
/// - GBK 巧合：每「字」1 前导 + 1 续 ⇒ 比例约 1.0。
///
/// 阈值取 1.5，两种分布离它都很远。另有一条护栏：出现 4 字节序列（emoji、
/// CJK 扩展 B）直接判 UTF-8——GBK 巧合几乎拼不出合法 4 字节。
///
/// 实测（CP936，2026-11-10，64 个 NC 高频词逐个验字节）：只有**状态、凭证、摘要、同**
/// 四个落在巧合区，约 6%。所以 bug 表现是间歇性的——一条注释里只要混进一个「接口」
/// 这类含 UTF-8 非法字节的词，整个文件又恢复正常。**其余高频词都不巧**（审批
/// `C9F3 C5FA` 的 `C5`、合同 `BACF CDAC` 的 `BA`、新增 `D0C2 D4F6` 的 `D4`
/// 都不是合法 UTF-8 续字节），别把这个名单凭记忆扩写。
/// 纯 ASCII 与带 BOM 的文件在调用方就已分流，不进入这里。
///
/// 已知局限（明示，不静默）：非 ASCII 内容几乎全是 2 字节字符（拉丁扩展为主）的
/// UTF-8 文件仍会被误判成 GBK——如 `café` 的 é（1 前导 + 1 续，与 GBK 单字同形）。
/// 取舍理由：NC 源码里「// 同」「// 是」这类**单字 GBK 注释**远多于西欧字符。
/// 实测代价（CP936，2026-11-10）：`café` 的 UTF-8 字节 `C3 A9` 恰好是合法 GBK 双字节、
/// 解成「茅」，于是显示成 `caf茅`——**用户看得到一个错字，但存盘字节原样写回、
/// 不丢数据**（`lossless` 仍为 true，因为重编码结果与磁盘一致）。也就是说这个误判
/// 的代价是「显示错、可切编码补救」，不是静默损坏。一旦文件里出现三字节的中文，
/// 比值立刻回到 ~2.0，café 也会被正确认回 UTF-8。
fn utf8_multibyte_shape_says_utf8(body: &[u8]) -> bool {
    let (mut lead, mut cont, mut has_four_byte) = (0usize, 0usize, false);
    let mut i = 0usize;
    while i < body.len() {
        let b = body[i];
        if b < 0x80 {
            i += 1;
            continue;
        }
        // `from_utf8` 已保证这里必是合法前导，匹配不到就是不可能分支
        let need = match b {
            0xC2..=0xDF => 1,
            0xE0..=0xEF => 2,
            0xF0..=0xF4 => {
                has_four_byte = true;
                3
            }
            _ => {
                lead += 1;
                i += 1;
                continue;
            }
        };
        lead += 1;
        cont += need;
        i += 1 + need;
    }
    if has_four_byte {
        return true;
    }
    lead > 0 && cont * 2 > lead * 3 // cont/lead > 1.5
}

pub(crate) fn utf16_encoding(bytes: &[u8]) -> Option<TextEncoding> {
    if bytes.starts_with(&[0xff, 0xfe, 0, 0]) || bytes.starts_with(&[0, 0, 0xfe, 0xff]) {
        return None;
    }
    match bytes.get(..2)? {
        [0xff, 0xfe] => Some(TextEncoding::Utf16Le),
        [0xfe, 0xff] => Some(TextEncoding::Utf16Be),
        _ => None,
    }
}

/// 解码：返回（文本，编码，是否带 BOM，解码时是否遇到无法映射的字节）。
fn decode(bytes: &[u8]) -> (String, TextEncoding, bool, bool) {
    if let Some(encoding) = utf16_encoding(bytes) {
        let decoder = if encoding == TextEncoding::Utf16Le {
            encoding_rs::UTF_16LE
        } else {
            encoding_rs::UTF_16BE
        };
        let (text, errors) = decoder.decode_without_bom_handling(&bytes[2..]);
        return (text.into_owned(), encoding, true, errors);
    }
    let (body, bom) = match bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        Some(rest) => (rest, true),
        None => (bytes, false),
    };
    match std::str::from_utf8(body) {
        Ok(s) if bom || !s.is_ascii() => {
            // UTF-8 解得开，还可能是 GBK 的字节巧合（见 `utf8_multibyte_shape_says_utf8`）
            if bom || utf8_multibyte_shape_says_utf8(body) {
                (s.to_owned(), TextEncoding::Utf8, bom, false)
            } else {
                let (cow, _, had_errors) = GBK.decode(body);
                (cow.into_owned(), TextEncoding::Gbk, false, had_errors)
            }
        }
        Ok(s) => (s.to_owned(), TextEncoding::Gbk, false, false),
        Err(_) => {
            let (cow, _, had_errors) = GBK.decode(body);
            (cow.into_owned(), TextEncoding::Gbk, false, had_errors)
        }
    }
}

/// 只判断编码（给编译器给每个源文件标 `[GBK]` / `[UTF-8]` 用），规则与读文件完全一致。
pub fn detect_encoding(bytes: &[u8]) -> TextEncoding {
    decode(bytes).1
}

/// 把字节按检测出的编码解码成文本（分析 import 等场景用，不关心是否无损）。
pub fn decode_lossy(bytes: &[u8]) -> String {
    decode(bytes).0
}

fn encode(text: &str, encoding: TextEncoding, has_bom: bool) -> Result<Vec<u8>, String> {
    match encoding {
        TextEncoding::Utf8 => {
            let mut out = Vec::with_capacity(text.len() + 3);
            if has_bom {
                out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
            }
            out.extend_from_slice(text.as_bytes());
            Ok(out)
        }
        TextEncoding::Gbk => {
            let (cow, _, had_errors) = GBK.encode(text);
            if had_errors {
                // 指出第一个写不出的字符：只说「请改用 UTF-8」用户无从下手，
                // 而字符级线索（常常是 emoji、生僻字、全角符号）能一眼定位。
                let bad = text.chars().find(|c| GBK.encode(&c.to_string()).2);
                let what = match bad {
                    Some(c) => format!("「{c}」"),
                    None => "部分字符".to_string(),
                };
                return Err(format!(
                    "UNENCODABLE:内容含 GBK 表示不了的字符 {what}，只能转成 UTF-8 保存"
                ));
            }
            Ok(cow.into_owned())
        }
        TextEncoding::Utf16Le | TextEncoding::Utf16Be => {
            let little = encoding == TextEncoding::Utf16Le;
            let mut out = Vec::with_capacity(text.len() * 2 + 2);
            if has_bom {
                out.extend_from_slice(if little { &[0xff, 0xfe] } else { &[0xfe, 0xff] });
            }
            for unit in text.encode_utf16() {
                out.extend(if little {
                    unit.to_le_bytes()
                } else {
                    unit.to_be_bytes()
                });
            }
            Ok(out)
        }
    }
}

/// 把编辑器的 `\n` 文本还原成目标换行。先把已有的 CRLF 归一，避免出现 `\r\r\n`。
fn apply_eol(text: &str, eol: Eol) -> Result<String, String> {
    match eol {
        Eol::Lf => Ok(text.replace("\r\n", "\n")),
        Eol::Crlf => Ok(text.replace("\r\n", "\n").replace('\n', "\r\n")),
        Eol::Mixed => Err("混合换行的文件不能直接保存，请先选择统一成 LF 或 CRLF".to_string()),
    }
}

/// 读文本文件，识别编码与换行，并校验能否无损往返。
///
/// 读期间文件可能被别的程序改写（编辑器 / AI / 编译器都在动这些源文件）：「先读内容、
/// 再取 mtime」有个窗口——内容读到旧的一半、mtime 是新的，之后保存时
/// `expected_mtime_ms` 冲突校验被骗过，旧内容就盖掉了别人的新改动。所以读前读后各
/// stat 一次，不等就是读到了半新半旧，有限重试后仍不稳定就明说（见 `read_stable`）。
pub fn read_text_file(path: &Path) -> Result<FileContent, String> {
    let (bytes, mtime) = read_stable(path)?;
    text_file_content(&bytes, mtime)
}

fn text_file_content(bytes: &[u8], mtime: u64) -> Result<FileContent, String> {
    let utf16 = utf16_encoding(bytes).is_some();
    if !utf16 && bytes.contains(&0) {
        return Err(BINARY_FILE_ERROR.to_string());
    }
    let (raw_text, encoding, has_bom, decode_err) = decode(bytes);
    let eol = detect_eol(if utf16 { raw_text.as_bytes() } else { bytes });

    // 无损校验：用将来保存时同样的路径重建字节，必须与磁盘逐字节一致。
    let rebuilt = match eol {
        Eol::Mixed => encode(&raw_text, encoding, has_bom),
        _ => apply_eol(&raw_text.replace("\r\n", "\n"), eol)
            .and_then(|t| encode(&t, encoding, has_bom)),
    };
    let lossless = !decode_err && rebuilt.map(|b| b == bytes).unwrap_or(false);

    let text = if eol == Eol::Crlf {
        raw_text.replace("\r\n", "\n")
    } else {
        raw_text
    };
    Ok(FileContent {
        text,
        encoding,
        has_bom,
        eol,
        lossless,
        size: bytes.len() as u64,
        mtime_ms: mtime,
    })
}

#[derive(serde::Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum FilePreview {
    Text {
        content: FileContent,
    },
    Image {
        mime: &'static str,
        data: String,
        size: u64,
    },
    Binary {
        size: u64,
        open_externally: bool,
    },
    TooLarge {
        size: u64,
        limit: u64,
        open_externally: bool,
    },
}

// Shell associations may execute some formats (such as JAR). For unknown formats,
// show the file in Explorer so the user can choose what to do with it.
pub fn can_open_preview_externally(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default();
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "pdf" | "doc" | "docx" | "xls" | "xlsx" | "zip" | "png" | "jpg" | "jpeg" | "gif" | "webp"
    )
}

pub fn read_file_preview(path: &Path) -> Result<FilePreview, String> {
    use base64::Engine as _;
    use std::io::Read as _;

    let metadata = std::fs::metadata(path).map_err(|e| format!("读取文件信息失败: {e}"))?;
    if !metadata.is_file() {
        return Err("不是文件".into());
    }
    let open_externally = can_open_preview_externally(path);
    if metadata.len() > MAX_FILE_BYTES {
        return Ok(FilePreview::TooLarge {
            size: metadata.len(),
            limit: MAX_FILE_BYTES,
            open_externally,
        });
    }
    // 文件可能在 stat 后变大，预览读取也要在实际读字节时限制大小。
    let (bytes, mtime) = read_stable_with(
        path,
        |p| {
            let mut bytes = Vec::new();
            std::fs::File::open(p)?
                .take(MAX_FILE_BYTES + 1)
                .read_to_end(&mut bytes)?;
            Ok(bytes)
        },
        mtime_ms,
    )?;
    let size = bytes.len() as u64;

    // 只以内建栅格格式预览图片，SVG/HTML 等文档按源码显示。
    let mime = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else {
        None
    };
    if let Some(mime) = mime {
        let data = base64::engine::general_purpose::STANDARD.encode(bytes);
        return Ok(FilePreview::Image { mime, data, size });
    }

    if bytes.starts_with(b"%PDF-")
        || (utf16_encoding(&bytes).is_none()
            && bytes
                .iter()
                .any(|&byte| matches!(byte, 0..=7 | 14..=26 | 28..=31)))
    {
        return Ok(FilePreview::Binary {
            size,
            open_externally,
        });
    }
    text_file_content(&bytes, mtime).map(|content| FilePreview::Text { content })
}

/// 稳定读取：读前读后各取一次 mtime 并核对长度，最多重试 3 次。
///
/// 返回的 `(字节, mtime)` 保证是同一时刻的磁盘状态（除非重试耗尽）。
/// `reader` / `mtime` 抽成参数只为单测能确定性地模拟「读到一半被改写」：
/// 直接用 `std::fs::read` + 真实 mtime 的话，同毫秒内的改写两次 stat 相等，
/// 测试会时红时绿（正是这个函数要防的那类事）。
///
/// 残余窗口（明示）：同一毫秒内、长度不变的改写仍然判不出（mtime 精度所限），
/// 要堵死得把期望值换成内容哈希（动前后端协议，单独评估）。
fn read_stable_with(
    path: &Path,
    reader: impl Fn(&Path) -> std::io::Result<Vec<u8>>,
    mtime: impl Fn(&Path) -> Result<u64, String>,
) -> Result<(Vec<u8>, u64), String> {
    for _ in 0..3 {
        let md = std::fs::metadata(path).map_err(|e| format!("读取文件信息失败: {e}"))?;
        if !md.is_file() {
            return Err("不是文件".to_string());
        }
        if md.len() > MAX_FILE_BYTES {
            return Err(format!(
                "文件过大（{} MB），超过 {} MB 上限",
                md.len() / 1024 / 1024,
                MAX_FILE_BYTES / 1024 / 1024
            ));
        }
        let before = mtime(path)?;
        let bytes = reader(path).map_err(|e| format!("读取文件失败: {e}"))?;
        let after = mtime(path)?;
        // 两次 mtime 相等、实读长度与预读一致，才认这次读取是稳定的
        if after == before && bytes.len() as u64 == md.len() {
            return Ok((bytes, after));
        }
    }
    Err("文件在读取期间被其他程序修改，请重试".to_string())
}

fn read_stable(path: &Path) -> Result<(Vec<u8>, u64), String> {
    // 包一层闭包：函数项过不了 `impl Fn(&Path)` 的高阶生命周期绑定
    read_stable_with(path, |p| std::fs::read(p), mtime_ms)
}

/// 写文本文件，返回写入后的修改时间。
///
/// - `expected_mtime_ms`：读取时记下的修改时间；磁盘上已变（别的程序/AI 改过）则返回以
///   `CONFLICT` 开头的错误，不覆盖。落盘前会在 `commit_checked` 里再校验一次，把
///   「冲突检查 → persist」之间的 TOCTOU 窗口收到最小（P1-6）。
/// - 同目录临时文件 + rename 保证目标不会被写成旧新混合的半截内容；临时文件在
///   commit 时先 `sync_all` 刷盘、再尽量 fsync 父目录，降低断电后目录项/数据回退的
///   概率。但 rename 本身只保证原子性、不保证持久性，极端断电仍可能丢本次写入。
pub(crate) fn encode_text_file(
    text: &str,
    encoding: TextEncoding,
    has_bom: bool,
    eol: Eol,
) -> Result<Vec<u8>, String> {
    encode(&apply_eol(text, eol)?, encoding, has_bom)
}

pub fn write_text_file(
    path: &Path,
    text: &str,
    encoding: TextEncoding,
    has_bom: bool,
    eol: Eol,
    expected_mtime_ms: Option<u64>,
) -> Result<u64, String> {
    if let Some(expected) = expected_mtime_ms {
        if mtime_ms(path)? != expected {
            return Err("CONFLICT: 文件在磁盘上已被其他程序修改".to_string());
        }
    }
    let bytes = encode(&apply_eol(text, eol)?, encoding, has_bom)?;

    // 原子替换：临时文件与目标同目录，写完 rename 覆盖。`write_all` 后刷盘，
    // `commit_checked` 在 persist 前再取一次 mtime 与落盘绑定（P1-6）；
    // 失败时临时文件由 `AtomicTarget` 析构时清掉。
    crate::atomic_file::write_atomic_checked(path, &bytes, expected_mtime_ms)?;
    mtime_ms(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmpdir(tag: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("ncwb-ws-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn file_preview_detects_image_headers_and_preserves_text_encoding() {
        let dir = tmpdir("preview-content");
        let path = dir.join("sample.java");
        for (bytes, expected) in [
            (&b"\x89PNG\r\n\x1a\n"[..], "image/png"),
            (&b"\xff\xd8\xff"[..], "image/jpeg"),
            (&b"GIF89a"[..], "image/gif"),
            (&b"RIFF\x04\x00\x00\x00WEBP"[..], "image/webp"),
        ] {
            std::fs::write(&path, bytes).unwrap();
            assert!(matches!(read_file_preview(&path).unwrap(),
                FilePreview::Image { mime, size, .. } if mime == expected && size == bytes.len() as u64));
        }
        let path = dir.join("sample.png");
        let (bytes, _, _) = GBK.encode("// 接口：凭证\r\n");
        std::fs::write(&path, &bytes).unwrap();
        assert!(
            matches!(read_file_preview(&path).unwrap(), FilePreview::Text { content }
            if content.text == "// 接口：凭证\n" && content.encoding == TextEncoding::Gbk)
        );
        std::fs::write(&path, [0xff, 0xfe, b'A', 0]).unwrap();
        assert!(
            matches!(read_file_preview(&path).unwrap(), FilePreview::Text { content }
            if content.text == "A" && content.encoding == TextEncoding::Utf16Le)
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn file_preview_distinguishes_binary_large_and_missing_files() {
        let dir = tmpdir("preview-fallback");
        let pdf = dir.join("test.PDF");
        std::fs::write(&pdf, b"%PDF-1.7").unwrap();
        assert!(matches!(
            read_file_preview(&pdf).unwrap(),
            FilePreview::Binary {
                size: 8,
                open_externally: true
            }
        ));
        let jar = dir.join("test.jar");
        std::fs::write(&jar, b"PK\x03\x04\x00").unwrap();
        assert!(matches!(
            read_file_preview(&jar).unwrap(),
            FilePreview::Binary {
                size: 5,
                open_externally: false
            }
        ));
        let size = MAX_FILE_BYTES + 1;
        std::fs::File::create(&pdf).unwrap().set_len(size).unwrap();
        assert!(matches!(read_file_preview(&pdf).unwrap(),
            FilePreview::TooLarge { size: actual, limit: MAX_FILE_BYTES, open_externally: true } if actual == size));
        assert!(read_file_preview(&dir.join("missing.txt")).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn gbk_file_roundtrips_and_keeps_crlf() {
        let d = tmpdir("gbk");
        let p = d.join("a.java");
        let (gbk, _, _) = GBK.encode("// 接口：凭证\r\nint a;\r\n");
        std::fs::write(&p, &gbk).unwrap();
        let c = read_text_file(&p).unwrap();
        assert_eq!(c.encoding, TextEncoding::Gbk);
        assert_eq!(c.eol, Eol::Crlf);
        assert!(c.lossless);
        assert_eq!(c.text, "// 接口：凭证\nint a;\n");
        write_text_file(&p, &c.text, c.encoding, c.has_bom, c.eol, Some(c.mtime_ms)).unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), gbk.as_ref());
    }

    #[test]
    fn utf8_with_chinese_stays_utf8() {
        let d = tmpdir("u8");
        let p = d.join("b.java");
        std::fs::write(&p, "// 接口\nint b;\n".as_bytes()).unwrap();
        let c = read_text_file(&p).unwrap();
        assert_eq!(c.encoding, TextEncoding::Utf8);
        assert_eq!(c.eol, Eol::Lf);
        assert!(c.lossless);
    }

    /// 🔴 2026-11-10 用户实景回归：GBK 文件里「凭证」搜不到。
    ///
    /// 「凭证」的 GBK 字节 `C6BE D6A4` 恰好是合法 UTF-8 双字节序列（解成
    /// `U+01BE U+05A4`），旧判据「UTF-8 解得开就信」把整个文件认成 UTF-8，
    /// 中文全变拉丁/希伯来字符。判据改成前导/续字节比例后必须认成 GBK。
    ///
    /// 词表是 CP936 实测的巧合区高频词（64 个词逐个验字节，只有这四个巧）：
    /// 凭证 `C6BE D6A4`、状态 `D7B4 CCAC`、摘要 `D5AA D2AA`、同 `CDAC`。
    /// 自证断言留在循环里——将来谁改了判据或词表，先炸的是「这些词到底还巧不巧」，
    /// 而不是让用例悄悄退化成一个永远走 GBK 分支的哑测试。
    #[test]
    fn gbk_字节巧合合法_utf8_时仍认_gbk() {
        for word in ["凭证", "状态", "摘要", "同"] {
            let src = format!("// {word}\nclass X {{}}\n");
            let (gbk, _, _) = GBK.encode(&src);
            assert!(
                std::str::from_utf8(&gbk).is_ok(),
                "{word} 的 GBK 字节必须恰好是合法 UTF-8（否则本用例没覆盖到巧合场景）"
            );
            assert_eq!(
                detect_encoding(&gbk),
                TextEncoding::Gbk,
                "{word} 被误判成 UTF-8"
            );
            assert_eq!(decode_lossy(&gbk), src, "{word} 解出来的文本不对");
        }
    }

    /// 反向护栏：真 UTF-8 高频词（1 前导 + 2 续）不能被误判成 GBK。
    /// 词表与上一个用例相同——同样的词，GBK 字节认 GBK、UTF-8 字节认 UTF-8。
    #[test]
    fn 真_utf8_高频词不会被误判成_gbk() {
        for word in ["凭证", "状态", "摘要", "同"] {
            let src = format!("// {word}\nclass X {{}}\n");
            assert_eq!(
                detect_encoding(src.as_bytes()),
                TextEncoding::Utf8,
                "{word} 被误判成 GBK"
            );
            assert_eq!(decode_lossy(src.as_bytes()), src);
        }
    }

    /// 单个汉字：GBK 是 1 前导 + 1 续（认 GBK），UTF-8 是 1 前导 + 2 续（认 UTF-8）。
    /// 单字注释（`// 同`）在 NC 源码里很常见，不能因为「只有一个字」就瞎猜。
    #[test]
    fn 单个汉字_按前导续字节比区分() {
        let (gbk, _, _) = GBK.encode("同");
        assert_eq!(detect_encoding(&gbk), TextEncoding::Gbk);
        assert_eq!(detect_encoding("同".as_bytes()), TextEncoding::Utf8);
    }

    /// 已知局限的固化：`café` 的 é（1 前导 + 1 续）与 GBK 单字同形，按 GBK 解释。
    /// 实测（CP936）字节 `C3 A9` 恰好是合法 GBK 双字节、解成「茅」，于是显示成
    /// `caf茅`——用户看得到一个错字；但重编码回 GBK 字节不变，`lossless` 仍为 true、
    /// 存盘不丢数据。这条用例钉住这两件事，谁改判据先得面对「显示错字但别改坏文件」。
    #[test]
    fn 西欧字符按_gbk_解释_显示错字但存盘不坏() {
        let d = tmpdir("cafe");
        let p = d.join("h.java");
        let raw = "caf\u{e9} // note\n".as_bytes().to_vec();
        std::fs::write(&p, &raw).unwrap();
        let c = read_text_file(&p).unwrap();
        assert_eq!(c.encoding, TextEncoding::Gbk);
        assert!(
            c.text.contains('茅'),
            "应按 GBK 解成错字让用户看出来，实际: {:?}",
            c.text
        );
        assert!(
            !c.text.contains('\u{e9}'),
            "不能把 é 原样解出来——那就没误判了"
        );
        assert!(c.lossless, "误判可以，但存盘必须字节级安全");
        write_text_file(&p, &c.text, c.encoding, c.has_bom, c.eol, Some(c.mtime_ms)).unwrap();
        assert_eq!(
            std::fs::read(&p).unwrap(),
            raw,
            "误判成 GBK 也不能把文件写坏"
        );
    }

    /// emoji（4 字节序列）直接判 UTF-8：GBK 巧合拼不出合法 4 字节序列。
    #[test]
    fn emoji_文件保持_utf8() {
        let s = "// \u{1F600} 凭证\n".as_bytes();
        assert_eq!(detect_encoding(s), TextEncoding::Utf8);
        assert_eq!(decode_lossy(s), "// \u{1F600} 凭证\n");
    }

    /// 中文一旦多起来，比值回到 ~2.0，混在西文里的 café 也会被认回 UTF-8。
    #[test]
    fn 中文为主时西欧字符不再拖偏判据() {
        let s = "// café 凭证状态\nclass X {}\n".as_bytes();
        assert_eq!(detect_encoding(s), TextEncoding::Utf8);
        assert_eq!(decode_lossy(s), "// café 凭证状态\nclass X {}\n");
    }

    /// 纯巧合词文件的完整读写往返：读对、存回去字节不变（编辑器保存依赖这条）。
    #[test]
    fn gbk_纯巧合词_文件读写往返() {
        let d = tmpdir("gbk-coincide");
        let p = d.join("p.java");
        let (gbk, _, _) = GBK.encode("// 凭证\r\nclass Pz {}\r\n");
        std::fs::write(&p, &gbk).unwrap();
        let c = read_text_file(&p).unwrap();
        assert_eq!(c.encoding, TextEncoding::Gbk);
        assert_eq!(c.eol, Eol::Crlf);
        assert!(c.lossless, "按 GBK 解释后必须能无损写回");
        assert_eq!(c.text, "// 凭证\nclass Pz {}\n");
        write_text_file(&p, &c.text, c.encoding, c.has_bom, c.eol, Some(c.mtime_ms)).unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), gbk.as_ref());
    }

    #[test]
    fn pure_ascii_defaults_to_gbk_and_bom_is_kept() {
        let d = tmpdir("ascii");
        let p = d.join("c.java");
        std::fs::write(&p, b"int c;\r\n").unwrap();
        assert_eq!(read_text_file(&p).unwrap().encoding, TextEncoding::Gbk);

        let p2 = d.join("d.java");
        let mut bom = vec![0xEF, 0xBB, 0xBF];
        bom.extend_from_slice(b"int d;\n");
        std::fs::write(&p2, &bom).unwrap();
        let c = read_text_file(&p2).unwrap();
        assert_eq!((c.encoding, c.has_bom), (TextEncoding::Utf8, true));
        assert!(c.lossless);
        write_text_file(&p2, &c.text, c.encoding, c.has_bom, c.eol, None).unwrap();
        assert_eq!(std::fs::read(&p2).unwrap(), bom);
    }

    #[test]
    fn mixed_eol_is_flagged_and_refuses_save() {
        let d = tmpdir("mixed");
        let p = d.join("e.java");
        std::fs::write(&p, b"a\r\nb\nc\r\n").unwrap();
        let c = read_text_file(&p).unwrap();
        assert_eq!(c.eol, Eol::Mixed);
        assert!(write_text_file(&p, &c.text, c.encoding, c.has_bom, c.eol, None).is_err());
        // 显式统一成 CRLF 后允许保存
        write_text_file(&p, "a\nb\nc\n", c.encoding, c.has_bom, Eol::Crlf, None).unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"a\r\nb\r\nc\r\n");
        // 孤立 CR 也算混合
        std::fs::write(&p, b"a\rb\n").unwrap();
        assert_eq!(read_text_file(&p).unwrap().eol, Eol::Mixed);
    }

    #[test]
    fn no_trailing_newline_is_preserved() {
        let d = tmpdir("nonl");
        let p = d.join("f.java");
        std::fs::write(&p, b"a\r\nb").unwrap();
        let c = read_text_file(&p).unwrap();
        assert!(c.lossless);
        write_text_file(&p, &c.text, c.encoding, c.has_bom, c.eol, None).unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"a\r\nb");
    }

    #[test]
    fn invalid_gbk_bytes_are_not_lossless() {
        let d = tmpdir("bad");
        let p = d.join("g.java");
        std::fs::write(&p, [0x61, 0xFF, 0xFE, 0x62]).unwrap();
        assert!(!read_text_file(&p).unwrap().lossless);
    }

    #[test]
    fn gbk_cannot_encode_emoji_but_utf8_can() {
        let d = tmpdir("emoji");
        let p = d.join("h.java");
        std::fs::write(&p, b"int h;\n").unwrap();
        assert!(write_text_file(
            &p,
            "// \u{1F600}\n",
            TextEncoding::Gbk,
            false,
            Eol::Lf,
            None
        )
        .is_err());
        assert!(write_text_file(
            &p,
            "// \u{1F600}\n",
            TextEncoding::Utf8,
            false,
            Eol::Lf,
            None
        )
        .is_ok());
    }

    #[test]
    fn external_modification_is_detected() {
        let d = tmpdir("conflict");
        let p = d.join("i.java");
        std::fs::write(&p, b"int i;\n").unwrap();
        let c = read_text_file(&p).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(30));
        std::fs::write(&p, b"int j;\n").unwrap(); // 别的程序改了
        let e = write_text_file(&p, &c.text, c.encoding, c.has_bom, c.eol, Some(c.mtime_ms))
            .unwrap_err();
        assert!(e.starts_with("CONFLICT"));
        assert_eq!(std::fs::read(&p).unwrap(), b"int j;\n"); // 没被覆盖
    }

    #[test]
    fn package_dirs_projects_occupied_packages_and_preserves_non_package_branches() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        for path in [
            "nccloud/itf/eye/portal/factory",
            "assets-data/nested",
            ".svn/hidden",
            "newpkg",
        ] {
            std::fs::create_dir_all(root.join(path)).unwrap();
        }
        std::fs::write(root.join("nccloud/itf/eye/portal/config.properties"), "").unwrap();
        std::fs::write(root.join("nccloud/itf/eye/portal/factory/Factory.java"), "").unwrap();
        let rows: Vec<_> = package_dirs(root)
            .unwrap()
            .into_iter()
            .map(|row| (row.relative.replace('\\', "/"), row.is_package))
            .collect();
        assert_eq!(
            rows,
            vec![
                ("assets-data".into(), false),
                ("nccloud/itf/eye/portal".into(), true),
                ("nccloud/itf/eye/portal/factory".into(), true),
                ("newpkg".into(), true),
            ]
        );
    }

    #[test]
    fn list_dir_sorts_dirs_first_and_hides_svn() {
        let d = tmpdir("ls");
        std::fs::create_dir_all(d.join(".svn")).unwrap();
        std::fs::create_dir_all(d.join("zdir")).unwrap();
        std::fs::write(d.join("B.txt"), b"").unwrap();
        std::fs::write(d.join("a.txt"), b"").unwrap();
        let names: Vec<_> = list_dir(&d).unwrap().into_iter().map(|i| i.name).collect();
        assert_eq!(names, vec!["zdir", "a.txt", "B.txt"]);
    }

    /// 工程元数据（Eclipse 的 `.settings` / `.classpath` 等）不进树；
    /// 同名但类型不同的一律按类型判：`.classpath` 是文件，不隐藏同名的目录。
    #[test]
    fn list_dir_hides_engine_metadata_only_by_kind() {
        let d = tmpdir("ls-meta");
        std::fs::create_dir_all(d.join(".settings")).unwrap();
        std::fs::create_dir_all(d.join(".nc-compile")).unwrap();
        std::fs::create_dir_all(d.join(".classpath")).unwrap(); // 同名目录：不是元数据文件，要显示
        std::fs::create_dir_all(d.join("bill")).unwrap();
        std::fs::write(d.join(".project"), b"").unwrap();
        std::fs::write(d.join(".classpath.bak"), b"").unwrap();
        std::fs::write(d.join("manifest.xml"), b"").unwrap();
        let names: Vec<_> = list_dir(&d).unwrap().into_iter().map(|i| i.name).collect();
        assert_eq!(
            names,
            vec![".classpath", "bill", ".classpath.bak", "manifest.xml"]
        );
    }

    /// 隐藏的只是列表；单独 path 访问仍可达（树以外没有入口，但 API 语义要一致）。
    #[test]
    fn hidden_names_match_case_insensitively() {
        assert!(is_hidden_entry(".SVN", true));
        assert!(is_hidden_entry(".Project", false));
        assert!(!is_hidden_entry("project", false));
        assert!(!is_hidden_entry("manifest.xml", false));
    }

    #[test]
    fn entry_name_validation_follows_windows_rules() {
        for bad in [
            "",
            "   ",
            " a.java",
            "a.java ",
            "a/b.java",
            "a\\b.java",
            "a:b.java",
            "a?b.java",
            "a*b.java",
            "a|b.java",
            "a\"b.java",
            "a<b.java",
            "a.b.",
            "con",
            "CON.java",
            "lpt9.txt",
        ] {
            assert!(validate_entry_name(bad).is_err(), "应拒绝：{bad:?}");
        }
        for ok in [
            "NewVoucherBO.java",
            "nc.voucher",
            "接口-转换.xml",
            "a b.txt",
            "console.java",
            "条目",
        ] {
            assert!(validate_entry_name(ok).is_ok(), "应通过：{ok:?}");
        }
    }

    #[test]
    fn 新建_java_类型按种类写入且拒绝同名() {
        use crate::file_template::JavaKind;
        let base = crate::test_support::tmp("create-java-type");
        let dir = base.join("gl/src/client/nc/ui/gl");
        std::fs::create_dir_all(&dir).unwrap();
        let p = create_java_type(&dir, "GlJob", JavaKind::BgPlugin).unwrap();
        let text = std::fs::read_to_string(&p).unwrap();
        assert!(text.starts_with("package nc.ui.gl;"));
        assert!(text.contains("class GlJob implements IBackgroundWorkPlugin"));
        assert!(create_java_type(&dir, "GlJob", JavaKind::Class).is_err());
        assert!(create_java_type(&dir, "bad name", JavaKind::Class).is_err());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn 模板新建_java_写骨架_其它文件仍是空文件() {
        let base = crate::test_support::tmp("create-templated");
        let dir = base.join("gl/src/private/nc/bs/gl");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("Old.java"), b"class Old {\r\n}\r\n").unwrap();

        let java = create_entry_templated(&dir, "NewBp.java", NewEntryKind::File).unwrap();
        assert_eq!(
            std::fs::read_to_string(&java).unwrap(),
            "package nc.bs.gl;\r\n\r\npublic class NewBp {\r\n\r\n}\r\n"
        );
        let itf = create_entry_templated(&dir, "IFoo.java", NewEntryKind::File).unwrap();
        assert!(std::fs::read_to_string(&itf)
            .unwrap()
            .contains("public interface IFoo {"));
        // 非 Java / 小写名：空文件
        let xml = create_entry_templated(&dir, "a.xml", NewEntryKind::File).unwrap();
        assert_eq!(std::fs::metadata(&xml).unwrap().len(), 0);
        let low = create_entry_templated(&dir, "util.java", NewEntryKind::File).unwrap();
        assert_eq!(std::fs::metadata(&low).unwrap().len(), 0);
        // 同名仍然拒绝，且不会覆盖已有内容
        assert!(create_entry_templated(&dir, "NewBp.java", NewEntryKind::File).is_err());
        assert!(std::fs::read_to_string(&java).unwrap().contains("NewBp"));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn create_entry_writes_empty_file_and_refuses_duplicate() {
        let d = tmpdir("create");
        let f = create_entry(&d, "A.java", NewEntryKind::File).unwrap();
        assert_eq!(std::fs::read(&f).unwrap(), b"");
        // 同名再建：文件、目录都拒绝
        assert!(create_entry(&d, "A.java", NewEntryKind::File).is_err());
        assert!(create_entry(&d, "A.java", NewEntryKind::Dir).is_err());
        let sub = create_entry(&d, "pkg", NewEntryKind::Dir).unwrap();
        assert!(sub.is_dir());
        // 父目录不存在 / 名字非法
        assert!(create_entry(&d.join("nope"), "B.java", NewEntryKind::File).is_err());
        assert!(create_entry(&d, "a:b", NewEntryKind::File).is_err());
    }

    #[test]
    fn rename_entry_keeps_content_and_refuses_occupied_target() {
        let d = tmpdir("rename");
        let a = create_entry(&d, "A.java", NewEntryKind::File).unwrap();
        std::fs::write(&a, b"class A {}\n").unwrap();
        let b = rename_entry(&a, "B.java").unwrap();
        assert_eq!(b.file_name().unwrap(), "B.java");
        assert!(!a.exists());
        assert_eq!(std::fs::read(&b).unwrap(), b"class A {}\n");

        create_entry(&d, "C.java", NewEntryKind::File).unwrap();
        assert!(rename_entry(&b, "C.java").is_err());
        assert!(rename_entry(&b, "x/y.java").is_err());
        assert_eq!(std::fs::read(&b).unwrap(), b"class A {}\n"); // 失败不动原文件
    }

    #[test]
    fn rename_entry_can_change_case_only() {
        let d = tmpdir("rename-case");
        let a = create_entry(&d, "Voucher.java", NewEntryKind::File).unwrap();
        std::fs::write(&a, b"// keep\n").unwrap();
        let b = rename_entry(&a, "voucher.java").unwrap();
        assert_eq!(std::fs::read(&b).unwrap(), b"// keep\n");
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 1); // 没有留下中转名
    }

    #[test]
    fn delete_entry_needs_recursive_for_dirs() {
        let d = tmpdir("delete");
        let sub = create_entry(&d, "pkg", NewEntryKind::Dir).unwrap();
        std::fs::write(sub.join("A.java"), b"").unwrap();
        assert!(delete_entry(&sub, false).is_err());
        assert!(sub.exists());
        delete_entry(&sub, true).unwrap();
        assert!(!sub.exists());
        let f = create_entry(&d, "B.java", NewEntryKind::File).unwrap();
        delete_entry(&f, false).unwrap();
        assert!(!f.exists());
    }

    #[test]
    fn count_files_walks_recursively_and_skips_svn() {
        let d = tmpdir("count");
        std::fs::create_dir_all(d.join("pkg/deep")).unwrap();
        std::fs::create_dir_all(d.join(".svn")).unwrap();
        std::fs::write(d.join("a.java"), b"").unwrap();
        std::fs::write(d.join("pkg/b.java"), b"").unwrap();
        std::fs::write(d.join("pkg/deep/c.java"), b"").unwrap();
        std::fs::write(d.join(".svn/entries"), b"").unwrap();
        assert_eq!(count_files(&d), 3);
    }

    #[test]
    fn 读取期间被改会重试并拿到稳定内容() {
        let d = tmpdir("race-once");
        let p = d.join("a.java");
        std::fs::write(&p, b"old\n").unwrap();
        let clock = std::cell::Cell::new(1_000u64);
        let calls = std::cell::Cell::new(0u32);
        // 第一次「读到一半」时文件被改写：内容与 mtime 都变了 → 前后不等 → 重试
        let (bytes, seen) = read_stable_with(
            &p,
            |path| {
                calls.set(calls.get() + 1);
                if calls.get() == 1 {
                    std::fs::write(path, b"new\n").unwrap();
                    clock.set(clock.get() + 10);
                }
                std::fs::read(path)
            },
            |_| Ok(clock.get()),
        )
        .unwrap();
        assert_eq!(bytes, b"new\n");
        assert_eq!(seen, 1_010);
        assert_eq!(calls.get(), 2);
    }

    #[test]
    fn 读取期间持续被改最终明确报错而不是静默返回() {
        let d = tmpdir("race-always");
        let p = d.join("a.java");
        std::fs::write(&p, b"v0\n").unwrap();
        let clock = std::cell::Cell::new(1_000u64);
        // 每次读都改写：三次都不稳定，必须报错——静默返回的就是「半新半旧」的内容
        let err = read_stable_with(
            &p,
            |path| {
                std::fs::write(path, b"x\n").unwrap();
                clock.set(clock.get() + 10);
                std::fs::read(path)
            },
            |_| Ok(clock.get()),
        )
        .unwrap_err();
        assert!(err.contains("读取期间"), "实际报错: {err}");
    }

    #[test]
    fn 稳定读取不受影响() {
        let d = tmpdir("race-stable");
        let p = d.join("a.java");
        std::fs::write(&p, b"class A {}\n").unwrap();
        let (bytes, mtime) = read_stable(&p).unwrap();
        assert_eq!(bytes, b"class A {}\n");
        assert_eq!(mtime, mtime_ms(&p).unwrap());
        // 顺带验证 read_text_file 仍走同一条路（编码/换行判定不变）
        let c = read_text_file(&p).unwrap();
        assert_eq!(c.text, "class A {}\n");
        assert!(c.lossless);
    }
}
