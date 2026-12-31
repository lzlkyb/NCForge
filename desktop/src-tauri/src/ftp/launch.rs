//! 测试发版与正式提交之间只传补丁，不向 FTP 发送本机路径、连接信息或凭据。
use super::{
    paths::{check_local_name, join},
    remote::{self, Remote},
    store::FtpServer,
    transfer::{nonce, upload_stream},
};
use crate::{app_error::AppError, atomic_file::write_atomic, release_client::ZipRow};
use chrono::Local;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{Read, Seek, Write};
use std::path::Path;
use std::sync::Mutex;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Artifact {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub sha: String,
    pub issue: String,
    pub note: String,
}

impl Artifact {
    // 与 HTTP 请求共用同一份字节。部署期间本地文件可能已经被下一次打包覆盖。
    pub fn tested(zip: &ZipRow, path: String, memo: &str) -> Self {
        Self {
            path,
            name: zip.filename.clone(),
            size: zip.data.len() as u64,
            sha: format!("{:x}", Sha256::digest(&zip.data)),
            issue: zip.questionid.clone(),
            note: if zip.note.is_empty() {
                memo.trim().into()
            } else {
                zip.note.clone()
            },
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub file: Artifact,
    pub at: i64,
    pub env: String,
    pub ok: bool,
    pub detail: String,
    pub submission: Option<Receipt>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    pub project: String,
    pub author: String,
    pub remote: String,
    pub sources: Vec<String>,
}

static WRITE: Mutex<()> = Mutex::new(());
const JOURNAL: &str = "release-artifacts.json";
pub fn history(dir: &Path) -> Result<Vec<Record>, AppError> {
    match std::fs::read(dir.join(JOURNAL)) {
        Ok(data) => serde_json::from_slice(&data)
            .map_err(|e| AppError::data("release.history", format!("读取补丁记录失败：{e}"))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(AppError::io("读取补丁记录", e)),
    }
}

pub fn append(dir: &Path, mut rows: Vec<Record>) -> Result<(), AppError> {
    let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    rows.extend(history(dir)?);
    rows.truncate(2000);
    let data = serde_json::to_vec(&rows)
        .map_err(|e| AppError::internal("release.history", e.to_string()))?;
    write_atomic(&dir.join(JOURNAL), &data).map_err(|e| AppError::env("release.history", e))
}

fn io(e: std::io::Error) -> AppError {
    AppError::io("读取补丁包", e)
}
fn zip_name(name: &str) -> Result<(), AppError> {
    check_local_name(name)?;
    if !name.to_ascii_lowercase().ends_with(".zip") {
        return Err(AppError::input("release.notZip", "请选择 ZIP 补丁包"));
    }
    Ok(())
}

// 正式提交时从已校验的快照上传，避免校验后重开路径读到另一份文件。
fn inspect(path: String, mut copy: impl Write) -> Result<Artifact, AppError> {
    let name = Path::new(&path)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_owned();
    zip_name(&name)?;
    let mut file = std::fs::File::open(&path).map_err(io)?;
    if !file.metadata().map_err(io)?.is_file() {
        return Err(AppError::input("release.notZip", "请选择文件"));
    }
    let mut hasher = Sha256::new();
    let mut buf = vec![0; 65536];
    let mut size = 0;
    loop {
        let n = file.read(&mut buf).map_err(io)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        copy.write_all(&buf[..n]).map_err(io)?;
        size += n as u64;
    }
    Ok(Artifact {
        path,
        name,
        size,
        sha: format!("{:x}", hasher.finalize()),
        issue: String::new(),
        note: String::new(),
    })
}
pub fn inspect_zip(path: String) -> Result<Artifact, AppError> {
    inspect(path, std::io::sink())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Submission {
    pub server: FtpServer,
    pub file: Artifact,
    pub date: String,
    pub author: String,
    pub sources: Vec<String>,
}

fn snapshot(dir: &Path, file: &Artifact) -> Result<std::fs::File, AppError> {
    let mut temp = tempfile::tempfile_in(dir).map_err(io)?;
    let actual = inspect(file.path.clone(), &mut temp)?;
    if actual.sha != file.sha || actual.size != file.size {
        return Err(AppError::input(
            "launch.changed",
            format!("{} 版本不一致，请重新定位原补丁包", file.name),
        ));
    }
    temp.rewind().map_err(io)?;
    let archive = zip::ZipArchive::new(&mut temp)
        .map_err(|_| AppError::input("launch.zip", "补丁不是有效的 ZIP 文件"))?;
    if archive.is_empty() {
        return Err(AppError::input("launch.zip", "不能提交空补丁包"));
    }
    drop(archive);
    temp.rewind().map_err(io)?;
    Ok(temp)
}

fn put_new(r: &mut dyn Remote, src: &mut dyn Read, size: u64, path: &str) -> Result<(), AppError> {
    if upload_stream(r, src, size, path, false, &mut |_| true)? {
        Ok(())
    } else {
        Err(AppError::data(
            "launch.exists",
            "服务器已有同名文件，未覆盖",
        ))
    }
}

pub fn publish(r: &mut dyn Remote, dir: &Path, input: Submission) -> Result<Record, AppError> {
    let Submission {
        server,
        file,
        date,
        author,
        sources,
    } = input;
    let date = chrono::NaiveDate::parse_from_str(&date, "%Y-%m-%d")
        .map_err(|_| AppError::input("launch.date", "请选择有效的提交日期"))?;
    let folder = join(
        &super::paths::normalize_dir(server.home())?,
        &date.to_string(),
    );
    zip_name(&file.name)?;
    check_local_name(&author)?;
    let mut temp = snapshot(dir, &file)?;
    let now = Local::now();
    let id = nonce()?;
    let stem = &file.name[..file.name.len() - 4];
    let name = format!(
        "{stem}__{author}__{}_{}.zip",
        now.format("%H%M%S"),
        &id[..12]
    );
    check_local_name(&name)?;
    let remote = join(&folder, &name);
    remote::ensure_dir(r, &folder)?;
    // 说明与 ZIP 分开保存，原包不变。先写说明，管理员只按已就位的 ZIP 汇总。
    let metadata = serde_json::json!({
        "name":file.name, "issue":file.issue, "note":file.note, "sha256":file.sha,
        "author":author, "sources":sources
    });
    let info = serde_json::to_vec_pretty(&metadata)
        .map_err(|e| AppError::internal("launch.note", e.to_string()))?;
    let side = format!("{remote}.json");
    put_new(r, &mut info.as_slice(), info.len() as u64, &side)?;
    if let Err(e) = put_new(r, &mut temp, file.size, &remote) {
        if matches!(r.stat(&remote), Ok(None)) {
            let _ = r.remove(&side);
        }
        return Err(e);
    }
    Ok(Record {
        file,
        at: Local::now().timestamp_millis(),
        env: server.name,
        ok: true,
        detail: String::new(),
        submission: Some(Receipt {
            project: server.id,
            author,
            remote,
            sources,
        }),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn 原包被等长替换后不能提交() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.zip");
        std::fs::write(&path, b"abc").unwrap();
        let file = inspect_zip(path.to_string_lossy().into_owned()).unwrap();
        std::fs::write(path, b"def").unwrap();
        assert_eq!(
            snapshot(dir.path(), &file).unwrap_err().code,
            "launch.changed"
        );
        let rec = Record {
            file,
            at: 1,
            env: "test".into(),
            ok: true,
            detail: String::new(),
            submission: None,
        };
        append(dir.path(), vec![rec.clone()]).unwrap();
        append(dir.path(), vec![rec]).unwrap();
        assert_eq!(history(dir.path()).unwrap().len(), 2);
    }
}
