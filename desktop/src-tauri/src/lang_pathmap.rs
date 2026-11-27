//! 真实目录 ↔ 影子目录的路径映射：把 LSP 报文里的影子路径换回真实路径，反之亦然。
//!
//! 从 `lang.rs` 拆出来（`lang.rs` 生产段曾涨到 697 行，越过 600 行红线）。
//! 这里全是纯字符串 / JSON 遍历，不认识 `LangSession` 等状态，可以独立单测。
//!
//! 三条规则必须同时成立，否则补全/跳转会静默错位：
//! - **最长前缀优先**：模块名之间存在前缀关系（实测 `gl` 与 `gl2`），按声明顺序取第一条会误命中。
//! - **前缀后必须是 `/` 或结束**：否则 `…/gl` 会吃掉 `…/gl2/…`。
//! - **路径字段只认 `path` 键**：DAP 的 `Source.path`，别的字符串不碰（正文里可能写着路径）。

use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::lsp::path_to_uri;

/// `path` 在 `base` 目录下的相对部分；不在其下返回 `None`。
///
/// Windows 路径不区分大小写，而前端传来的路径大小写取决于用户填的工作区根，
/// `base` 却是 canonicalize 后的真实大小写——用 `Path::strip_prefix` 会把大小写不同的同一目录当成不同目录，
/// 于是整个模块的文件都会被判成「不在模块里」，补全全部静默失效。
/// 只对 ASCII 折叠大小写（保持字节长度，返回的相对部分取自原路径）。
///
/// 返回的相对部分必须仍是「模块目录下的普通子路径」：`..` / `.` 段一律拒绝。
/// 调用方会把它拼到影子目录上（`shadow_dir.join(rel)`），放行 `..\..\x` 等于让
/// 前端指定的任意路径越过影子根，映射出的 URI 再发给 jdt.ls。
pub fn rel_under(base: &str, path: &str) -> Option<String> {
    let norm = |s: &str| s.trim_start_matches(r"\\?\").replace('/', "\\");
    let (b, p) = (norm(base), norm(path));
    let b = b.trim_end_matches('\\');
    let head = p.get(..b.len())?;
    if !head.eq_ignore_ascii_case(b) {
        return None;
    }
    let rest = &p[b.len()..];
    let rel = rest.strip_prefix('\\').filter(|r| !r.is_empty())?;
    if rel.split(['\\', '/']).any(|seg| seg == ".." || seg == ".") {
        return None;
    }
    Some(rel.to_string())
}

/// 一条「真实目录 ↔ 影子目录」的对应，两侧都是 **URI 前缀**（不带尾斜杠）。
///
/// single 模式下只有一条；flat 模式下每个源码模块一条（实测 53 条）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PathPair {
    pub real: String,
    pub shadow: String,
}

impl PathPair {
    pub fn new(real_dir: &Path, shadow_dir: &Path) -> Self {
        Self {
            real: path_to_uri(&real_dir.to_string_lossy()),
            shadow: path_to_uri(&shadow_dir.to_string_lossy()),
        }
    }
}

/// 多前缀映射：按**最长前缀**选一条 `PathPair` 再做头替换。
///
/// 为什么必须最长优先：模块名之间存在前缀关系（实测工作区里有 `gl` 与 `gl2`、
/// `ic` 与 `ic-*`）。若按声明顺序取第一条，`file:///…/ws/gl2/A.java` 会被
/// `gl` 这条误命中——`swap_head` 的「rest 必须以 `/` 开头」保护在这里不成立，
/// 因为 `gl2` 的 rest 是 `2/A.java`，本来就过不了；真正的风险是
/// **同一个影子目录被两条规则都能解释**的嵌套布局（`ws` 与 `ws/gl` 都建了链接）。
///
/// 语义与 `swap_prefix` 完全一致：只换字符串值的开头与对象的键，不动正文。
pub fn swap_prefix_multi(v: &Value, pairs: &[PathPair], to_shadow: bool) -> Value {
    match v {
        Value::String(s) => Value::String(swap_one_multi(s, pairs, to_shadow)),
        Value::Array(a) => Value::Array(
            a.iter()
                .map(|x| swap_prefix_multi(x, pairs, to_shadow))
                .collect(),
        ),
        Value::Object(m) => Value::Object(
            m.iter()
                .map(|(k, x)| {
                    (
                        swap_one_multi(k, pairs, to_shadow),
                        swap_prefix_multi(x, pairs, to_shadow),
                    )
                })
                .collect(),
        ),
        _ => v.clone(),
    }
}

/// 单个字符串的多前缀替换。没有命中原样返回。
fn swap_one_multi(s: &str, pairs: &[PathPair], to_shadow: bool) -> String {
    let mut best: Option<(usize, &str)> = None; // (前缀长度, 目标前缀)
    for p in pairs {
        let (from, to) = if to_shadow {
            (p.real.as_str(), p.shadow.as_str())
        } else {
            (p.shadow.as_str(), p.real.as_str())
        };
        let Some(rest) = s.strip_prefix(from) else {
            continue;
        };
        // 与 `swap_head` 同一条边界规则：前缀之后必须是 `/` 或结束。
        if !(rest.is_empty() || rest.starts_with('/')) {
            continue;
        }
        // 不用 `is_none_or`：它要 Rust 1.82+，而本项目的 MSRV 没定那么高。
        let better = match best {
            Some((n, _)) => from.len() > n,
            None => true,
        };
        if better {
            best = Some((from.len(), to));
        }
    }
    match best {
        Some((n, to)) => format!("{to}{}", &s[n..]),
        None => s.to_string(),
    }
}

/// 把 JSON 里所有以 `from` 开头的 URI 字符串换成 `to` 开头。
///
/// 只换「字符串值的开头」，不会动正文里碰巧出现的同样文字（比如源码里写着一个 file:/// 路径）。
/// 对象的**键**也要换：`WorkspaceEdit.changes` 的键就是文件 URI，
/// 漏掉的话编辑清单里每个文件仍停在影子路径上——前端按真实路径找 model、
/// 找标签页全部落空，表现是「改了但哪儿也看不见」，重命名的预览也会列出影子目录。
pub fn swap_prefix(v: &Value, from: &str, to: &str) -> Value {
    match v {
        Value::String(s) => Value::String(swap_head(s, from, to)),
        Value::Array(a) => Value::Array(a.iter().map(|x| swap_prefix(x, from, to)).collect()),
        Value::Object(m) => Value::Object(
            m.iter()
                .map(|(k, x)| (swap_head(k, from, to), swap_prefix(x, from, to)))
                .collect(),
        ),
        _ => v.clone(),
    }
}

/// 把 JSON 里所有名为 `path` 的字符串字段，从 `from_dir` 目录下换到 `to_dir` 目录下。
///
/// 只认 `path` 键（DAP 的 `Source.path`），其它字符串不动；大小写、斜杠风格不敏感，
/// 含 `..` 的路径不换（见 `rel_under`）。
/// 单模块版路径字段映射 —— 现在只给单测当「一条特例」的回归基线用，
/// 生产走 `swap_path_fields_multi`（`LangSession::from_server_paths`）。
#[cfg(test)]
pub(crate) fn swap_path_fields(v: &Value, from_dir: &Path, to_dir: &Path) -> Value {
    // 参数方向是 (影子, 真实)，而 `roots` 存 (真实, 影子)，这里刻意反过来传。
    swap_path_fields_multi(v, &[(to_dir.to_path_buf(), from_dir.to_path_buf())])
}

/// 多模块版本：`path` 字段按**最长影子前缀**换回对应模块的真实目录。
///
/// 单模块（single 模式）时与旧实现逐字节等价 —— 旧实现就是它的 1 条特例。
pub(crate) fn swap_path_fields_multi(v: &Value, roots: &[(PathBuf, PathBuf)]) -> Value {
    match v {
        Value::Array(a) => {
            Value::Array(a.iter().map(|x| swap_path_fields_multi(x, roots)).collect())
        }
        Value::Object(m) => Value::Object(
            m.iter()
                .map(|(k, x)| {
                    let swapped = match (k.as_str(), x) {
                        ("path", Value::String(s)) => map_one_path(s, roots),
                        _ => swap_path_fields_multi(x, roots),
                    };
                    (k.clone(), swapped)
                })
                .collect(),
        ),
        _ => v.clone(),
    }
}

/// 把一个影子路径换到它所属模块的真实目录下；不属于任何模块则原样返回。
fn map_one_path(s: &str, roots: &[(PathBuf, PathBuf)]) -> Value {
    match find_root(roots, s, true) {
        Some((real, rel)) => {
            // rel_under 只做字符串替换，返回的相对部分始终是反斜杠分隔。
            // 直接 Path::join 在 unix 上会拼出 `…/gl\src\A.java` 这种混斜杠路径，
            // 这里先换回本平台的分隔符再拼。
            let rel = rel.replace('\\', std::path::MAIN_SEPARATOR_STR);
            Value::String(real.join(rel).to_string_lossy().into_owned())
        }
        None => Value::String(s.to_string()),
    }
}

/// 在 `roots` 里按**最长前缀**找 `path` 属于哪一条，返回（对侧目录, 相对路径）。
///
/// `from_shadow = true` 表示 `path` 是影子侧路径，返回真实目录；反之返回影子目录。
/// 最长优先是必需的：flat 下 53 条前缀里存在嵌套（工作区根与某个模块目录都登记过）。
pub(crate) fn find_root<'a>(
    roots: &'a [(PathBuf, PathBuf)],
    path: &str,
    from_shadow: bool,
) -> Option<(&'a PathBuf, String)> {
    let mut best: Option<(usize, &PathBuf, String)> = None;
    for (real, shadow) in roots {
        let (base, target) = if from_shadow {
            (shadow, real)
        } else {
            (real, shadow)
        };
        let base_s = base.to_string_lossy();
        let Some(rel) = rel_under(&base_s, path) else {
            continue;
        };
        let better = match best {
            Some((n, _, _)) => base_s.len() > n,
            None => true,
        };
        if better {
            best = Some((base_s.len(), target, rel));
        }
    }
    best.map(|(_, target, rel)| (target, rel))
}

/// 字符串开头是 `from` 就换成 `to` 开头，否则原样返回。
///
/// 前缀后必须是结尾或 `/`，否则 `…/gl` 会误伤同名前缀的 `…/gl2`。
fn swap_head(s: &str, from: &str, to: &str) -> String {
    match s.strip_prefix(from) {
        Some(rest) if rest.is_empty() || rest.starts_with('/') => format!("{to}{rest}"),
        _ => s.to_string(),
    }
}
