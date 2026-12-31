//! 保留实际发出的补丁内容标识和按环境分组的回执，供之后选择上线包。
use super::{read_rows, AppError, Artifact, ReleaseEnvResult, ReleaseRowInput, ZipRow};
use crate::ftp::launch::{self, Record};
use std::path::PathBuf;

pub(super) fn prepare(
    rows: Vec<ReleaseRowInput>,
    description: &str,
) -> Result<(Vec<ZipRow>, Vec<Artifact>), AppError> {
    let paths = rows
        .iter()
        .map(|r| r.path.trim().to_string())
        .collect::<Vec<_>>();
    let zips = read_rows(rows)?;
    let files = zips
        .iter()
        .zip(paths)
        .map(|(z, p)| Artifact::tested(z, p, description))
        .collect::<Vec<_>>();
    Ok::<_, AppError>((zips, files))
}

pub(super) async fn remember(
    dir: PathBuf,
    files: &[Artifact],
    groups: &[(usize, Vec<usize>)],
    results: &mut [ReleaseEnvResult],
) {
    let mut records = vec![];
    let at = chrono::Local::now().timestamp_millis();
    for (result, (_, picked)) in results.iter_mut().zip(groups) {
        for &idx in picked {
            let file = files[idx].clone();
            records.push(Record {
                file: file.clone(),
                at,
                env: result.name.clone(),
                ok: result.ok,
                detail: result.msg.clone(),
                submission: None,
            });
            if result.ok {
                result.artifacts.push(file);
            }
        }
    }
    // 本机记录写入失败不能把已经成功的服务端提交变成可重试的失败。

    if !matches!(
        tauri::async_runtime::spawn_blocking(move || launch::append(&dir, records)).await,
        Ok(Ok(()))
    ) {
        for result in results {
            result.msg.push_str("（本机补丁记录保存失败）");
        }
    }
}
