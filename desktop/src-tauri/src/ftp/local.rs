//! 左栏的本地目录：列目录、改名、删除（进回收站，误删还能找回）。
//!
//! 空路径在 Windows 上表示「此电脑」：列出各个盘符，在 `D:\` 再往上就到这里。

use std::path::{Path, PathBuf};

use serde::Serialize;

use super::paths::{check_local_name, check_name};
use super::remote::{sort_entries, unix_secs, Entry};
use crate::app_error::AppError;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    /// 规整后的当前目录；前端之后的操作都用它，不用输入框里的文字。
    pub path: String,
    /// 上级目录，已到顶层是 `None`。
    pub parent: Option<String>,
    pub entries: Vec<Entry>,
}

pub fn home() -> String {
    std::env::var(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).unwrap_or_default()
}

fn io_err(what: &str, path: &Path, e: std::io::Error) -> AppError {
    AppError::io(&format!("{what} {}", path.display()), e)
}

pub fn list(path: &str) -> Result<Listing, AppError> {
    if path.is_empty() && cfg!(windows) {
        return Ok(drives());
    }
    let dir = PathBuf::from(if path.is_empty() { "/" } else { path });
    let read = std::fs::read_dir(&dir).map_err(|e| io_err("打开目录", &dir, e))?;
    let mut entries = Vec::new();
    for item in read.flatten() {
        // 个别项读不了属性（没权限、正被占用）只跳过它，不能让整个目录报错
        let Ok(meta) = item.metadata() else { continue };
        if hidden(&meta) {
            continue;
        }
        entries.push(Entry {
            name: item.file_name().to_string_lossy().into_owned(),
            is_dir: meta.is_dir(),
            size: if meta.is_dir() { 0 } else { meta.len() },
            modified: meta.modified().ok().and_then(unix_secs),
        });
    }
    sort_entries(&mut entries);
    let parent = match dir.parent() {
        Some(p) => Some(p.to_string_lossy().into_owned()),
        None if cfg!(windows) => Some(String::new()),
        None => None,
    };
    Ok(Listing {
        path: dir.to_string_lossy().into_owned(),
        parent,
        entries,
    })
}

#[cfg(windows)]
fn hidden(meta: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const HIDDEN: u32 = 0x2;
    meta.file_attributes() & HIDDEN != 0
}

#[cfg(not(windows))]
fn hidden(_: &std::fs::Metadata) -> bool {
    false
}

fn drives() -> Listing {
    let entries = (b'A'..=b'Z')
        .map(|c| format!("{}:\\", c as char))
        .filter(|d| Path::new(d).exists())
        .map(|name| Entry {
            name,
            is_dir: true,
            size: 0,
            modified: None,
        })
        .collect();
    Listing {
        path: String::new(),
        parent: None,
        entries,
    }
}

fn child(dir: &str, name: &str) -> Result<PathBuf, AppError> {
    check_name(name)?;
    if dir.is_empty() {
        return Err(AppError::input("ftp.badPath", "请先进入一个盘或文件夹"));
    }
    Ok(Path::new(dir).join(name))
}

pub fn rename(dir: &str, from: &str, to: &str) -> Result<(), AppError> {
    check_local_name(to)?;
    let (src, dst) = (child(dir, from)?, child(dir, to)?);
    // std::fs::rename 会直接盖掉同名文件；只改大小写时 Windows 上 exists 也是 true，放行
    if dst.exists() && !from.eq_ignore_ascii_case(to) {
        return Err(AppError::input("ftp.exists", format!("「{to}」已经存在")));
    }
    std::fs::rename(&src, &dst).map_err(|e| io_err("改名", &src, e))
}

/// 在 `dir` 下建一个目录，返回完整路径。
pub fn mkdir(dir: &str, name: &str) -> Result<String, AppError> {
    check_local_name(name)?;
    let path = child(dir, name)?;
    if path.exists() {
        return Err(AppError::input("ftp.exists", format!("「{name}」已经存在")));
    }
    std::fs::create_dir(&path).map_err(|e| io_err("建目录", &path, e))?;
    Ok(path.to_string_lossy().into_owned())
}

/// 「打开」要的位置：没选就是当前目录。返回 (路径, 是不是目录)。
pub fn open_target(dir: &str, name: Option<&str>) -> Result<(PathBuf, bool), AppError> {
    let path = match name {
        Some(n) => child(dir, n)?,
        None if dir.is_empty() => {
            return Err(AppError::input("ftp.badPath", "请先进入一个盘或文件夹"))
        }
        None => PathBuf::from(dir),
    };
    let is_dir = path.is_dir();
    if !is_dir && !path.exists() {
        return Err(AppError::input(
            "ftp.gone",
            format!("{} 已经不存在，请刷新", path.display()),
        ));
    }
    Ok((path, is_dir))
}

/// 在 `base` 下逐级建子目录（如 2026\2026-12-30），已有的跳过，返回完整路径。
pub fn ensure_dir(base: &str, parts: &[String]) -> Result<String, AppError> {
    if !Path::new(base).is_absolute() {
        return Err(AppError::input("ftp.badPath", "本地默认目录要是完整路径"));
    }
    let mut path = PathBuf::from(base);
    for part in parts {
        check_local_name(part)?;
        path.push(part);
    }
    std::fs::create_dir_all(&path).map_err(|e| io_err("建目录", &path, e))?;
    Ok(path.to_string_lossy().into_owned())
}

pub fn trash(dir: &str, names: &[String]) -> Result<(), AppError> {
    let paths = names
        .iter()
        .map(|n| child(dir, n))
        .collect::<Result<Vec<_>, _>>()?;
    trash::delete_all(&paths)
        .map_err(|e| AppError::env("ftp.trash", format!("移到回收站失败：{e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 列目录_文件夹在前_改名不盖同名() {
        let dir = crate::test_support::tmp("ftp-local");
        std::fs::create_dir_all(dir.join("子目录")).unwrap();
        std::fs::write(dir.join("b.zip"), b"PK").unwrap();
        std::fs::write(dir.join("a.zip"), b"PK").unwrap();
        let d = dir.to_string_lossy().into_owned();
        let names = |l: Listing| l.entries.into_iter().map(|e| e.name).collect::<Vec<_>>();
        assert_eq!(names(list(&d).unwrap()), ["子目录", "a.zip", "b.zip"]);
        assert_eq!(rename(&d, "a.zip", "b.zip").unwrap_err().code, "ftp.exists");
        assert_eq!(
            rename(&d, "a.zip", "../x.zip").unwrap_err().code,
            "ftp.badName"
        );
        rename(&d, "a.zip", "c.zip").unwrap();
        assert_eq!(names(list(&d).unwrap()), ["子目录", "b.zip", "c.zip"]);
        let made = mkdir(&d, "新 目录").unwrap();
        assert_eq!(Path::new(&made), dir.join("新 目录"));
        assert_eq!(mkdir(&d, "b.zip").unwrap_err().code, "ftp.exists");
        assert_eq!(mkdir(&d, "CON").unwrap_err().code, "ftp.badName");
        assert_eq!(
            open_target(&d, Some("新 目录")).unwrap(),
            (dir.join("新 目录"), true)
        );
        assert_eq!(
            open_target(&d, Some("b.zip")).unwrap(),
            (dir.join("b.zip"), false)
        );
        assert_eq!(open_target(&d, None).unwrap(), (dir.clone(), true));
        assert_eq!(
            open_target(&d, Some("没有.zip")).unwrap_err().code,
            "ftp.gone"
        );
        std::fs::remove_dir(dir.join("新 目录")).unwrap();
        assert_eq!(
            list(&d).unwrap().parent,
            dir.parent().map(|p| p.to_string_lossy().into_owned())
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn 按日期建本地目录_逐级建_名字不能带路径() {
        let dir = crate::test_support::tmp("ftp-today");
        let d = dir.to_string_lossy().into_owned();
        let parts = ["2026".to_string(), "2026-12-30".to_string()];
        let made = ensure_dir(&d, &parts).unwrap();
        assert_eq!(Path::new(&made), dir.join("2026").join("2026-12-30"));
        assert!(Path::new(&made).is_dir());
        assert_eq!(
            ensure_dir(&d, &parts).unwrap(),
            made,
            "已有的再建一次不报错"
        );
        let bad = ["..".to_string()];
        assert_eq!(ensure_dir(&d, &bad).unwrap_err().code, "ftp.badName");
        assert_eq!(ensure_dir("patch", &parts).unwrap_err().code, "ftp.badPath");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
