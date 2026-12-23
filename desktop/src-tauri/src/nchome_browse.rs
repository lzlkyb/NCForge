//! Read-only access to ordinary entries under the configured NC installation.

use crate::security::write_path_guard::WritePathGuard;
use std::fs::{self, Metadata, OpenOptions};
use std::io::Read;
use std::path::{Path, PathBuf};

const MAX_FILE: u64 = 4 * 1024 * 1024;
const BLOCKED: &str = "NCHOME 中的符号链接、目录联接和路径别名已阻断";

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum EntryKind {
    Directory,
    File,
    Blocked,
}

#[derive(Debug, serde::Serialize)]
pub struct NcHomeEntry {
    pub(crate) name: String,
    pub(crate) kind: EntryKind,
}

fn is_link(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
    }
    #[cfg(not(windows))]
    {
        metadata.file_type().is_symlink()
    }
}

fn pin_directory(path: &Path) -> Result<WritePathGuard, String> {
    // Holding each ancestor on Windows also prevents replacement by a junction mid-read.
    WritePathGuard::pin_parent(&path.join("_"))
}

pub(crate) fn root(configured: &Path) -> Result<PathBuf, String> {
    if !configured.is_absolute() {
        return Err("NC 安装目录必须是绝对路径".into());
    }
    let _pin = pin_directory(configured)?;
    let path = configured.canonicalize().map_err(|e| e.to_string())?;
    if !path.is_dir() {
        return Err("NC 安装目录不可用".into());
    }
    Ok(path)
}

fn member_path(root: &Path, relative: &str) -> Result<PathBuf, String> {
    // The IPC path uses slash-separated names on every platform. Reject before joining so
    // drive prefixes, alternate data streams and dot components never reach the filesystem.
    if !crate::library_index::valid_entry(relative) {
        return Err("无效的 NCHOME 相对路径".into());
    }
    let mut path = root.to_path_buf();
    path.extend(relative.split('/'));
    Ok(path)
}

fn ordinary_member(path: &Path) -> Result<Metadata, String> {
    let metadata = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    // A literal comparison also rules out filesystem aliases such as NTFS short names.
    if is_link(&metadata) || path.canonicalize().map_err(|e| e.to_string())? != path {
        return Err(BLOCKED.into());
    }
    Ok(metadata)
}

pub(crate) fn list(root: &Path, directory: &str) -> Result<Vec<NcHomeEntry>, String> {
    let path = if directory.is_empty() {
        root.to_path_buf()
    } else {
        member_path(root, directory)?
    };
    let _pin = pin_directory(&path)?;
    if !ordinary_member(&path)?.is_dir() {
        return Err("NCHOME 条目不是目录".into());
    }
    let mut entries = Vec::new();
    for entry in fs::read_dir(&path).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let Ok(name) = entry.file_name().into_string() else {
            // A lossy name could resolve to a different file when sent back through JSON.
            continue;
        };
        let kind = match entry.metadata() {
            _ if !crate::library_index::valid_entry(&name) => EntryKind::Blocked,
            Ok(m) if !is_link(&m) && m.is_dir() => EntryKind::Directory,
            Ok(m) if !is_link(&m) && m.is_file() => EntryKind::File,
            _ => EntryKind::Blocked,
        };
        entries.push(NcHomeEntry { name, kind });
    }
    entries.sort_unstable_by(|a, b| a.kind.cmp(&b.kind).then_with(|| a.name.cmp(&b.name)));
    Ok(entries)
}

pub(crate) fn read(root: &Path, entry: &str, limit: u64) -> Result<Vec<u8>, String> {
    let path = member_path(root, entry)?;
    let _pin = WritePathGuard::pin_parent(&path)?;
    let before = ordinary_member(&path)?;
    if !before.is_file() {
        return Err("NCHOME 条目不是普通文件".into());
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0);
    }
    let file = options.open(&path).map_err(|e| e.to_string())?;
    let opened = file.metadata().map_err(|e| e.to_string())?;
    if is_link(&opened) || !opened.is_file() {
        return Err(BLOCKED.into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if (before.dev(), before.ino()) != (opened.dev(), opened.ino()) {
            return Err("NCHOME 文件已变化，请重试".into());
        }
    }
    if opened.len() > limit {
        return Err("NCHOME 文件超过读取上限".into());
    }
    let mut bytes = Vec::new();
    file.take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > limit {
        return Err("NCHOME 文件超过读取上限".into());
    }
    Ok(bytes)
}

pub(crate) fn read_file(root: &Path, entry: &str) -> Result<Vec<u8>, String> {
    read(root, entry, MAX_FILE)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_one_level_with_directories_first_and_reads_regular_files() {
        let fixture = tempfile::tempdir().unwrap();
        let home = root(&fixture.path().canonicalize().unwrap()).unwrap();
        fs::create_dir(home.join("modules")).unwrap();
        fs::write(home.join("modules").join("配置 #1.xml"), b"<nc/>").unwrap();
        fs::write(home.join("readme.txt"), b"nc").unwrap();
        let entries = list(&home, "").unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(
            (entries[0].name.as_str(), entries[0].kind),
            ("modules", EntryKind::Directory)
        );
        assert_eq!(
            (entries[1].name.as_str(), entries[1].kind),
            ("readme.txt", EntryKind::File)
        );
        assert_eq!(list(&home, "modules").unwrap()[0].name, "配置 #1.xml");
        assert_eq!(read_file(&home, "modules/配置 #1.xml").unwrap(), b"<nc/>");
        assert!(read(&home, "readme.txt", 1).is_err());
        assert!(list(&home, "readme.txt").is_err());
        assert!(read_file(&home, "modules").is_err());
    }

    #[test]
    fn rejects_traversal_prefixes_and_alternate_data_streams() {
        let home = tempfile::tempdir().unwrap();
        let home = home.path().canonicalize().unwrap();
        for entry in [
            "../outside",
            "modules/../x",
            "./x",
            "/x",
            "modules//x",
            "modules/",
            r"modules\x",
            "D:/other",
            "config.xml:stream",
        ] {
            assert!(member_path(&home, entry).is_err(), "accepted {entry}");
        }
        assert!(member_path(&home, "").is_err());
    }

    fn link_dir(target: &Path, link: &Path) {
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, link).unwrap();
        #[cfg(windows)]
        {
            // Junctions work on Windows test machines without symlink creation privileges.
            let output = std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(crate::nc_home::strip_verbatim(link))
                .arg(crate::nc_home::strip_verbatim(target))
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        }
    }

    #[test]
    fn shows_but_never_traverses_internal_or_external_directory_links() {
        let fixture = tempfile::tempdir().unwrap();
        let base = fixture.path().canonicalize().unwrap();
        let home = base.join("nc");
        let inside = home.join("modules");
        let outside = base.join("nc-other");
        fs::create_dir_all(&inside).unwrap();
        fs::create_dir(&outside).unwrap();
        fs::write(inside.join("A.txt"), b"inside").unwrap();
        fs::write(outside.join("A.txt"), b"outside").unwrap();
        link_dir(&inside, &home.join("internal-alias"));
        link_dir(&outside, &home.join("external-alias"));
        let listed = list(&home, "").unwrap();
        assert_eq!(
            listed
                .iter()
                .filter(|e| e.kind == EntryKind::Blocked)
                .count(),
            2
        );
        for alias in ["internal-alias", "external-alias"] {
            assert!(list(&home, alias).is_err());
            assert!(read_file(&home, &format!("{alias}/A.txt")).is_err());
            assert!(root(&home.join(alias)).is_err());
        }
        assert_eq!(read_file(&home, "modules/A.txt").unwrap(), b"inside");
    }

    #[cfg(unix)]
    #[test]
    fn revalidates_a_file_replaced_after_listing() {
        let fixture = tempfile::tempdir().unwrap();
        let parent = fixture.path().canonicalize().unwrap();
        let home = parent.join("nc");
        let file = home.join("A.txt");
        let other = parent.join("other.txt");
        fs::create_dir(&home).unwrap();
        fs::write(&file, b"before").unwrap();
        fs::write(&other, b"outside").unwrap();
        assert_eq!(list(&home, "").unwrap()[0].kind, EntryKind::File);
        fs::remove_file(&file).unwrap();
        std::os::unix::fs::symlink(other, file).unwrap();
        assert!(read_file(&home, "A.txt").is_err());
        assert_eq!(list(&home, "").unwrap()[0].kind, EntryKind::Blocked);
    }
}
