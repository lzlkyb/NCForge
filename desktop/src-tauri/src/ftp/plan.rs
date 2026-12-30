//! 传输计划：把选中项展开成要建的目录和要传的文件；传之前据此查同名。

use std::path::{Path, PathBuf};

use serde::Serialize;

use super::paths::{check_local_name, check_name, join, with_suffix};
use super::remote::{self, walk, Remote};
use super::transfer::{Direction, Pick};
use crate::app_error::AppError;

/// 一项展开后的内容：要建的目录（先父后子）和要传的文件 `(相对路径, 源路径, 大小)`。
/// 相对路径以选中项的名字开头，用 `/` 连接，和同名弹窗里的一致。
#[derive(Debug, Default)]
pub struct Plan {
    pub dirs: Vec<String>,
    pub files: Vec<(String, String, u64)>,
}

impl Plan {
    pub(super) fn bytes(&self) -> u64 {
        self.files.iter().map(|f| f.2).sum()
    }
}

/// `suffix` 是渲染好的上传文件名后缀，插在每个文件的扩展名前；文件夹名不变。
pub fn plan_up(from_dir: &str, name: &str, suffix: &str) -> Result<Plan, AppError> {
    fn go(dir: &Path, prefix: &str, suffix: &str, plan: &mut Plan) -> Result<(), AppError> {
        let read = std::fs::read_dir(dir)
            .map_err(|e| AppError::io(&format!("读取文件夹 {}", dir.display()), e))?;
        let mut entries: Vec<_> = read.flatten().collect();
        entries.sort_by_key(|e| e.file_name());
        for e in entries {
            let name = e.file_name().to_string_lossy().into_owned();
            // 不跟符号链接和目录联接：可能指回上级，递归停不下来
            let Ok(kind) = e.file_type() else { continue };
            if kind.is_dir() {
                let rel = format!("{prefix}/{name}");
                plan.dirs.push(rel.clone());
                go(&e.path(), &rel, suffix, plan)?;
            } else if kind.is_file() {
                let size = e.metadata().map(|m| m.len()).unwrap_or(0);
                plan.files.push((
                    format!("{prefix}/{}", with_suffix(&name, suffix)),
                    e.path().to_string_lossy().into_owned(),
                    size,
                ));
            }
        }
        Ok(())
    }
    check_name(name)?;
    let src = Path::new(from_dir).join(name);
    let meta =
        std::fs::metadata(&src).map_err(|e| AppError::io(&format!("读取 {}", src.display()), e))?;
    let mut plan = Plan::default();
    if meta.is_dir() {
        plan.dirs.push(name.to_string());
        go(&src, name, suffix, &mut plan)?;
    } else {
        plan.files.push((
            with_suffix(name, suffix),
            src.to_string_lossy().into_owned(),
            meta.len(),
        ));
    }
    Ok(plan)
}

/// 下载的名字来自服务器，不可信：每一级都要能当 Windows 文件名，否则整项失败。
pub fn plan_down(r: &mut dyn Remote, from_dir: &str, pick: &Pick) -> Result<Plan, AppError> {
    check_local_name(&pick.name)?;
    let src = join(from_dir, &pick.name);
    let mut plan = Plan::default();
    if pick.is_dir {
        let tree = walk(r, &src)?;
        plan.dirs.push(pick.name.clone());
        for d in tree.dirs {
            plan.dirs.push(format!("{}/{d}", pick.name));
        }
        for (rel, e) in tree.files {
            plan.files
                .push((format!("{}/{rel}", pick.name), join(&src, &rel), e.size));
        }
    } else {
        let st = r
            .stat(&src)?
            .ok_or_else(|| AppError::data("ftp.remote", format!("服务器上已经没有 {src}")))?;
        plan.files.push((pick.name.clone(), src, st.size));
    }
    for rel in plan.dirs.iter().chain(plan.files.iter().map(|f| &f.0)) {
        rel.split('/').try_for_each(check_local_name)?;
    }
    Ok(plan)
}

pub(super) fn local_target(dir: &str, rel: &str) -> PathBuf {
    rel.split('/')
        .fold(PathBuf::from(dir), |p, part| p.join(part))
}

/// 同名弹窗里的一行。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Conflict {
    /// 相对目标目录的路径，选了覆盖就原样传回来。
    pub rel: String,
    pub size: u64,
    pub existing_size: u64,
    pub existing_modified: Option<i64>,
}

/// 查同名（设置为「询问」时传输前调用）。`r` 是浏览用的连接。
/// `suffix` 要和随后入队的一致，查的才是真正要写的名字。
pub fn conflicts(
    r: &mut dyn Remote,
    direction: Direction,
    from_dir: &str,
    picks: &[Pick],
    to_dir: &str,
    suffix: &str,
) -> Result<Vec<Conflict>, AppError> {
    let mut out = Vec::new();
    for pick in picks {
        match direction {
            Direction::Up => {
                for (rel, _, size) in plan_up(from_dir, &pick.name, suffix)?.files {
                    if let Some(st) = r.stat(&join(to_dir, &rel))? {
                        out.push(Conflict {
                            rel,
                            size,
                            existing_size: st.size,
                            existing_modified: st.modified,
                        });
                    }
                }
            }
            Direction::Down => {
                for (rel, _, size) in plan_down(r, from_dir, pick)?.files {
                    if let Ok(m) = std::fs::metadata(local_target(to_dir, &rel)) {
                        out.push(Conflict {
                            rel,
                            size,
                            existing_size: m.len(),
                            existing_modified: m.modified().ok().and_then(remote::unix_secs),
                        });
                    }
                }
            }
        }
    }
    Ok(out)
}
