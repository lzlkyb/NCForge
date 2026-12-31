//! 远程路径与文件名。前端只传「目录 + 名字」，路径在这里拼，名字先校验：
//! 带 `/`、`..` 的名字会把删除、改名、下载引到别的目录去。

use crate::app_error::AppError;

fn bad(name: &str, why: &str) -> AppError {
    AppError::input("ftp.badName", format!("名字「{name}」{why}"))
}

/// 要操作的名字和用户输入的新名字：只能是一级名字，不能带路径。
pub fn check_name(name: &str) -> Result<(), AppError> {
    if name.trim().is_empty() || name == "." || name == ".." {
        return Err(bad(name, "不能为空，也不能是 . 或 .."));
    }
    if name
        .chars()
        .any(|c| c == '/' || c == '\\' || c.is_control())
    {
        return Err(bad(name, "不能含 / \\ 或控制字符"));
    }
    Ok(())
}

/// 要写到本机的名字（下载、本地改名）：另外不能是 Windows 不认的名字。
/// 服务器上的文件名不可信，`CON`、`a:b` 这类名字在 Windows 上会写到别处或写不进去。
pub fn check_local_name(name: &str) -> Result<(), AppError> {
    check_name(name)?;
    let stem = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    let numbered = |prefix: &str| {
        stem.len() == 4 && stem.starts_with(prefix) && matches!(stem.as_bytes()[3], b'1'..=b'9')
    };
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || numbered("COM")
        || numbered("LPT");
    if reserved || name.contains(['<', '>', ':', '"', '|', '?', '*']) || name.ends_with(['.', ' '])
    {
        return Err(bad(name, "在 Windows 上不能当文件名"));
    }
    Ok(())
}

/// 上传文件名后缀（模板或渲染好的）：拼进文件名后，远程是 Windows 服务器也要能当文件名。
pub fn check_suffix(suffix: &str) -> Result<(), AppError> {
    if suffix
        .chars()
        .any(|c| c.is_control() || r#"\/:*?"<>|"#.contains(c))
    {
        return Err(AppError::input(
            "ftp.badSuffix",
            format!("上传文件名后缀「{suffix}」不能含 \\ / : * ? \" < > | 或控制字符"),
        ));
    }
    Ok(())
}

/// 后缀插在扩展名前：`补丁.zip` + `_张三` → `补丁_张三.zip`。
/// 没有扩展名或点开头的名字（`.gitignore`）直接接在最后。
pub fn with_suffix(name: &str, suffix: &str) -> String {
    match name.rfind('.') {
        Some(i) if i > 0 => format!("{}{suffix}{}", &name[..i], &name[i..]),
        _ => format!("{name}{suffix}"),
    }
}

/// 远程目录规整成 `/a/b`：以 `/` 开头、去掉重复和末尾的 `/`，根目录是 `/`。
pub fn normalize_dir(path: &str) -> Result<String, AppError> {
    let path = path.trim();
    if !path.starts_with('/') {
        return Err(AppError::input(
            "ftp.badPath",
            format!("远程路径要以 / 开头：{path}"),
        ));
    }
    let parts: Vec<&str> = path.split('/').filter(|p| !p.is_empty()).collect();
    for part in &parts {
        check_name(part)?;
    }
    Ok(format!("/{}", parts.join("/")))
}

pub fn parent(dir: &str) -> Option<String> {
    match dir.rfind('/') {
        _ if dir == "/" => None,
        Some(0) => Some("/".into()),
        Some(i) => Some(dir[..i].to_string()),
        None => None,
    }
}

/// `rel` 可以是多级相对路径（`文件夹/子文件`）。
pub fn join(dir: &str, rel: &str) -> String {
    if dir.ends_with('/') {
        format!("{dir}{rel}")
    } else {
        format!("{dir}/{rel}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 名字不能带路径() {
        assert!(check_name("7691_采购.zip").is_ok());
        assert!(check_name("带 空格.zip").is_ok());
        for bad in ["", " ", ".", "..", "a/b", "../x", "a\\b", "a\r\nDELE x"] {
            assert!(check_name(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn 写到本机的名字还要避开_windows_保留名() {
        assert!(check_local_name("7691_采购.zip").is_ok());
        assert!(check_local_name("COM0.txt").is_ok());
        assert!(check_local_name("console.log").is_ok());
        for bad in [
            "CON", "nul.txt", "COM1", "lpt9.zip", "a:b", "x?.zip", "end.", "end ",
        ] {
            assert!(check_local_name(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn 后缀插在扩展名前_不能含_windows_非法字符() {
        assert_eq!(
            with_suffix("补丁.zip", "_张三_2026-12-30"),
            "补丁_张三_2026-12-30.zip"
        );
        assert_eq!(with_suffix("a.tar.gz", "_x"), "a.tar_x.gz");
        assert_eq!(with_suffix("README", "_x"), "README_x");
        assert_eq!(with_suffix(".gitignore", "_x"), ".gitignore_x");
        assert_eq!(with_suffix("补丁.zip", ""), "补丁.zip");
        assert!(check_suffix("_张三_YYYY-MM-DD").is_ok());
        for bad in ["_a/b", "_a\\b", "_12:30", "_?", "_\t"] {
            assert!(check_suffix(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn 远程目录规整_上级_拼接() {
        assert_eq!(normalize_dir(" /patch//2026/ ").unwrap(), "/patch/2026");
        assert_eq!(normalize_dir("/").unwrap(), "/");
        assert!(normalize_dir("patch").is_err());
        assert!(normalize_dir("/patch/../other").is_err());
        assert!(normalize_dir("/patch\r\nx").is_err());
        assert_eq!(parent("/patch/2026").as_deref(), Some("/patch"));
        assert_eq!(parent("/patch").as_deref(), Some("/"));
        assert_eq!(parent("/"), None);
        assert_eq!(join("/", "a.zip"), "/a.zip");
        assert_eq!(join("/patch", "旧版/a.zip"), "/patch/旧版/a.zip");
    }
}
