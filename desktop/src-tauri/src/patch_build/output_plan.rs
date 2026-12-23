//! 落位预览与出包共用同一份文件映射，Java 与它的编译产物按源码一起选。

use std::collections::BTreeMap;
use std::fs::{self, File};
use std::sync::atomic::AtomicBool;
use std::time::{Duration, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::{check_cancel, BuildOptions, PatchItem, Problem};
use crate::patch_view as pv;

pub const RESCAN_REQUIRED: &str = "补丁落位或文件已变化，请重扫改动";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchOutput {
    pub source: String,
    /// Java 主类或整文件替换在 ZIP 中的完整路径。
    pub target: String,
    /// 当前识别出的文件；Java 源码与所有类文件写在同一目录。
    pub entries: Vec<String>,
    pub predicted: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchOutputPlan {
    pub revision: String,
    pub outputs: Vec<PatchOutput>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchOutputReview {
    /// 所有参加复核的源码路径，包括未勾选的候选来源。
    pub files: Vec<String>,
    pub revision: String,
}

pub(super) struct ArchiveFile<'a> {
    pub path: &'a str,
    pub entry: String,
    pub is_class: bool,
}

pub(super) fn is_java(item: &PatchItem) -> bool {
    item.section.needs_class() && item.pkg_rel.ends_with(".java")
}

pub(super) fn archive_files(item: &PatchItem) -> impl Iterator<Item = ArchiveFile<'_>> {
    let name = item.pkg_rel.rsplit('/').next().unwrap_or(&item.pkg_rel);
    std::iter::once(ArchiveFile {
        path: &item.path,
        entry: format!("{}/{name}", item.target),
        is_class: false,
    })
    .chain(item.classes.iter().map(move |class| ArchiveFile {
        path: &class.path,
        entry: format!("{}/{}", item.target, class.name),
        is_class: true,
    }))
}

#[derive(Serialize)]
struct FileVersion {
    resolved: String,
    modified: Option<Duration>,
    sha256: String,
}

impl FileVersion {
    fn read(path: &str) -> Option<Self> {
        let resolved = fs::canonicalize(path).ok()?;
        let metadata = fs::metadata(&resolved).ok()?;
        if !metadata.is_file() {
            return None;
        }
        let modified = metadata.modified().ok();
        let mut file = File::open(&resolved).ok()?;
        let mut hash = Sha256::new();
        let len = std::io::copy(&mut file, &mut hash).ok()?;
        let after = file.metadata().ok()?;
        if len != metadata.len() || len != after.len() || modified != after.modified().ok() {
            return None;
        }
        Some(Self {
            resolved: pv::norm(&resolved.to_string_lossy()),
            modified: modified.and_then(|time| time.duration_since(UNIX_EPOCH).ok()),
            sha256: format!("{:x}", hash.finalize()),
        })
    }
}

pub(super) struct Snapshot {
    pub plan: PatchOutputPlan,
    versions: BTreeMap<String, Option<FileVersion>>,
}

impl Snapshot {
    pub fn capture(
        options: &BuildOptions,
        items: &mut [PatchItem],
        canceled: Option<&AtomicBool>,
    ) -> Result<Self, String> {
        let mut outputs = Vec::new();
        let mut versions = BTreeMap::new();
        let mut layout = BTreeMap::new();

        for item in items {
            if let Some(canceled) = canceled {
                check_cancel(canceled)?;
            }
            if item.target.is_empty() {
                // 路径不属于补丁布局，保留它在扫描指纹里，但没有可展示的落位。
                layout.insert(item.path.clone(), (true, Vec::new()));
                continue;
            }

            let expected_class =
                is_java(item).then(|| format!("{}.class", pv::stem_of(&item.pkg_rel)));
            let files: Vec<_> = archive_files(item)
                .map(|file| (file.entry, file.path.to_owned()))
                .collect();
            for (_, path) in &files {
                let version = versions
                    .entry(path.clone())
                    .or_insert_with(|| FileVersion::read(path));
                if version.is_none() && !item.blocked {
                    item.blocked = true;
                    item.problems.push(Problem {
                        level: "error".to_owned(),
                        text: format!("无法确认文件版本：{path}。请重扫改动"),
                    });
                }
            }

            let (target, predicted) = if let Some(name) = expected_class {
                let predicted = !item.classes.iter().any(|class| class.name == name);
                (format!("{}/{name}", item.target), predicted)
            } else {
                (files[0].0.clone(), false)
            };
            outputs.push(PatchOutput {
                source: item.path.clone(),
                target,
                entries: files.iter().map(|(entry, _)| entry.clone()).collect(),
                predicted,
            });
            layout.insert(item.path.clone(), (item.blocked, files));
        }

        // 不受 SVN 返回顺序影响。物理文件路径也参与指纹，切换到有相同字节的另一产物根仍需复核。
        let serialized = serde_json::to_vec(&(
            &options.root,
            &options.out_root,
            &options.nc_home,
            layout,
            &versions,
        ))
        .map_err(|error| format!("记录补丁落位失败：{error}"))?;
        let revision = format!("{:x}", Sha256::digest(&serialized));
        Ok(Self {
            plan: PatchOutputPlan { revision, outputs },
            versions,
        })
    }

    pub fn verify_bytes(&self, path: &str, bytes: &[u8]) -> Result<(), String> {
        let version = self.versions.get(path).and_then(Option::as_ref);
        if version.is_some_and(|v| v.sha256 == format!("{:x}", Sha256::digest(bytes))) {
            Ok(())
        } else {
            Err(format!("{RESCAN_REQUIRED}：{path}"))
        }
    }
}
