#[cfg(windows)]
use std::os::windows::fs::MetadataExt;
use std::path::{Component, Path, PathBuf};

/// 在原子写期间钉住目标父目录，阻止校验后被换成 junction 再写跑白名单。
#[derive(Debug)]
pub(crate) struct WritePathGuard {
    #[cfg(windows)]
    handles: Vec<windows::Win32::Foundation::HANDLE>,
}

impl WritePathGuard {
    pub(crate) fn pin_parent(path: &Path) -> Result<Self, String> {
        let parent = path
            .parent()
            .ok_or_else(|| "目标路径没有上级目录".to_string())?;
        // 这个 `mut` 只在 Windows 的 `guard.handles.push(...)` 用到。不能把它拆成
        // 局部 Vec 最后再构造 guard：错误路径上已打开的句柄要靠 guard 的 Drop 关掉。
        // 非 Windows 上没有 handles 字段，按平台精确抑制。
        #[allow(unused_mut)]
        let mut guard = Self {
            #[cfg(windows)]
            handles: Vec::new(),
        };
        let mut current = PathBuf::new();
        for component in parent.components() {
            current.push(component.as_os_str());
            // 单独盘符（D:）不是目录；从随后的根目录（D:\）才开始校验。
            if matches!(component, Component::Prefix(_)) {
                continue;
            }
            let metadata = match std::fs::symlink_metadata(&current) {
                Ok(metadata) => metadata,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => break,
                Err(error) => return Err(format!("校验写入路径失败：{error}")),
            };
            if metadata.file_type().is_symlink() || is_reparse_point(&metadata) {
                return Err(format!(
                    "Path traverses a reparse point (symlink/junction): {}",
                    current.display()
                ));
            }
            if !metadata.is_dir() {
                return Err(format!("写入路径包含非目录：{}", current.display()));
            }
            #[cfg(windows)]
            guard.handles.push(open_pinned_directory(&current)?);
        }
        Ok(guard)
    }
}

#[cfg(windows)]
fn is_reparse_point(metadata: &std::fs::Metadata) -> bool {
    metadata.file_attributes() & windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT.0
        != 0
}

#[cfg(not(windows))]
fn is_reparse_point(_: &std::fs::Metadata) -> bool {
    false
}

#[cfg(windows)]
fn open_pinned_directory(path: &Path) -> Result<windows::Win32::Foundation::HANDLE, String> {
    use std::os::windows::ffi::OsStrExt;

    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{
        CreateFileW, GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
        FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_READ, FILE_SHARE_READ, FILE_SHARE_WRITE,
        OPEN_EXISTING,
    };

    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    // 不共享 DELETE：目录在本次写入期间不能被改名或替换。
    let handle = unsafe {
        CreateFileW(
            PCWSTR::from_raw(wide.as_ptr()),
            FILE_GENERIC_READ.0,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            None,
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
            None,
        )
    }
    .map_err(|error| format!("钉住写入目录失败：{error}"))?;
    let mut info = BY_HANDLE_FILE_INFORMATION {
        dwFileAttributes: 0,
        ftCreationTime: Default::default(),
        ftLastAccessTime: Default::default(),
        ftLastWriteTime: Default::default(),
        dwVolumeSerialNumber: 0,
        nFileSizeHigh: 0,
        nFileSizeLow: 0,
        nNumberOfLinks: 0,
        nFileIndexHigh: 0,
        nFileIndexLow: 0,
    };
    if let Err(error) = unsafe { GetFileInformationByHandle(handle, &mut info) } {
        let _ = unsafe { windows::Win32::Foundation::CloseHandle(handle) };
        return Err(format!("读取写入目录信息失败：{error}"));
    }
    if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
        let _ = unsafe { windows::Win32::Foundation::CloseHandle(handle) };
        return Err(format!(
            "Path traverses a reparse point (symlink/junction): {}",
            path.display()
        ));
    }
    if info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY.0 == 0 {
        let _ = unsafe { windows::Win32::Foundation::CloseHandle(handle) };
        return Err(format!("写入路径包含非目录：{}", path.display()));
    }
    Ok(handle)
}

// Drop 必须无条件实现：只在 Windows 下有 Drop 的话，mac 上 `drop(guard)` 会被
// clippy 判成 `drop_non_drop`（-D warnings 直接失败），而且非 Windows 上也确实
// 没有要释放的句柄。平台差异收进函数体。
impl Drop for WritePathGuard {
    fn drop(&mut self) {
        #[cfg(windows)]
        for handle in &self.handles {
            let _ = unsafe { windows::Win32::Foundation::CloseHandle(*handle) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::tmp;

    #[test]
    fn pinned_parent_still_allows_atomic_replacement() {
        let root = tmp("write-guard");
        let file = root.join("a.txt");
        std::fs::write(&file, b"old").unwrap();
        let guard = WritePathGuard::pin_parent(&file).unwrap();
        crate::atomic_file::write_atomic(&file, b"new").unwrap();
        drop(guard);
        assert_eq!(std::fs::read(&file).unwrap(), b"new");
    }

    #[cfg(windows)]
    #[test]
    fn junction_parent_is_rejected_before_any_write() {
        let root = tmp("write-guard-junction");
        let outside = tmp("write-guard-outside");
        let link = root.join("linked");
        let output = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(&outside)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stdout)
        );
        let error = WritePathGuard::pin_parent(&link.join("a.txt")).unwrap_err();
        assert!(error.contains("reparse point"), "{error}");
        assert!(!outside.join("a.txt").exists());
    }

    #[cfg(windows)]
    #[test]
    fn pinned_parent_cannot_be_renamed_until_write_finishes() {
        let root = tmp("write-guard-pin");
        let child = root.join("child");
        std::fs::create_dir(&child).unwrap();
        let guard = WritePathGuard::pin_parent(&child.join("a.txt")).unwrap();
        assert!(std::fs::rename(&child, root.join("moved")).is_err());
        drop(guard);
        std::fs::rename(&child, root.join("moved")).unwrap();
    }
}
