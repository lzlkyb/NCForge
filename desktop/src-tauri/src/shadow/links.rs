//! 影子目录的链接与清扫（junction / symlink IO）。
//!
//! 从 `shadow.rs` 拆出（2026-11-25，Rust 体量红线）：那边是「影子工程长什么样」
//! （渲染 + 生成），这边是「影子目录怎么落盘」的机械层，两件事混在一个文件里
//! 都把对方衬小了。对外只暴露 `ensure_link`（`shadow` 再导出，外部路径不变）；
//! `sweep_shadow` 给 `shadow::generate` 用；`strip_links` / `unlink_if_link` 给
//! `lang_cmds::remove_legacy_shadow` 用（清理旧版共用目录时**只能摘链接**，不能挪实体、
//! 更不能 `remove_dir_all`）；`write_if_changed` 给 `shadow::generate` 用（`pub(super)`）；
//! 测试要用的 `is_link` / `remove_link` / `ORPHAN_MARK` 同样 `pub(super)`。
//!
//! **安全**：本模块对工作副本只读。影子目录里唯一会被删的东西是「链接」本身
//! （`remove_dir` 只摘链接、不碰目标），且仅限确实是链接的条目——绝不对影子
//! 目录里的任何路径做 `remove_dir_all`，那会沿 junction 删到用户源码。

use std::path::{Path, PathBuf};

// 只有 Windows 的 create_link（mklink /J）用得到；非 Windows 平台导入会报 unused。
#[cfg(windows)]
use std::process::Command;

use super::OUTPUT_DIR;

#[cfg(windows)]
fn create_link(link: &Path, target: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    // junction 不需要管理员权限（目录符号链接需要）。std 没有创建 junction 的接口，只能走 mklink
    let out = Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(link)
        .arg(target)
        .creation_flags(0x0800_0000)
        .output()
        .map_err(|e| format!("无法调用 mklink: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(format!(
            "创建目录链接失败（{} → {}）",
            link.display(),
            target.display()
        ))
    }
}

#[cfg(not(windows))]
fn create_link(link: &Path, target: &Path) -> Result<(), String> {
    std::os::unix::fs::symlink(target, link).map_err(|e| format!("创建目录链接失败: {e}"))
}

/// 摘掉一个链接。只用 `remove_dir`（对 junction 只删链接本身），目标目录原样不动。
pub(super) fn remove_link(link: &Path) -> Result<(), String> {
    std::fs::remove_dir(link)
        .or_else(|_| std::fs::remove_file(link))
        .map_err(|e| format!("摘除目录链接失败（{}）: {e}", link.display()))
}

pub(super) fn is_link(p: &Path) -> bool {
    std::fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_symlink())
}

/// 站到一边去的旧副本的后缀（`aert` → `aert.orphan-20261107-160012`）。
pub(super) const ORPHAN_MARK: &str = ".orphan-";

/// 把影子目录里挡路的实体改名挪开（**不删**）。
///
/// 影子目录是纯派生数据区（工作副本里才是本体），但真出现异常时删除仍是不必要的风险：
/// 改名留下一份证据，用户能自己翻、也能自己删。
fn move_aside(path: &Path) -> Result<PathBuf, String> {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .ok_or_else(|| format!("影子目录条目没有文件名: {}", path.display()))?;
    // 复用现成的 UTC 时间戳格式化，别为这点事写第三份日期数学
    let stamp = crate::bmf_publish::utc_stamp_compact(crate::build_state::now_ms());
    let mut dest = path.with_file_name(format!("{name}{ORPHAN_MARK}{stamp}"));
    for n in 2..100 {
        if std::fs::symlink_metadata(&dest).is_err() {
            break;
        }
        dest = path.with_file_name(format!("{name}{ORPHAN_MARK}{stamp}-{n}"));
    }
    std::fs::rename(path, &dest).map_err(|e| {
        format!(
            "影子目录里的 {} 不是链接，改名挪开也失败了（{e}）；请手工删除它后重试",
            path.display()
        )
    })?;
    Ok(dest)
}

/// 确保 `link` 是指向 `target` 的链接。返回是否有改动。
///
/// 已存在但不是链接的实体（备份/复制工具会把 junction **展开**成真目录再还原），
/// 不再中止整个语言服务：改名挪开（见 [`move_aside`]）后照常建链接，
/// 挪到哪记进 `displaced`，由调用方记日志。以前这里直接报错，用户只看到
/// 「影子目录不是链接」，除了手工删目录没有出路。
pub fn ensure_link(
    link: &Path,
    target: &Path,
    displaced: &mut Vec<(PathBuf, PathBuf)>,
) -> Result<bool, String> {
    if std::fs::symlink_metadata(link).is_ok() {
        if !is_link(link) {
            displaced.push((link.to_path_buf(), move_aside(link)?));
        } else {
            let same = matches!(
                (std::fs::canonicalize(link), std::fs::canonicalize(target)),
                (Ok(a), Ok(b)) if a == b
            );
            if same {
                return Ok(false);
            }
            remove_link(link)?;
        }
    }
    create_link(link, target)?;
    Ok(true)
}

/// 清掉影子目录里不属于当前工程的东西，返回是否有改动。
///
/// - 链接：直接摘（切模块时旧模块的链接，目标目录原样不动）
/// - 非链接的普通目录（被外部工具展开的副本）：改名挪开，不删
/// - 文件、点开头的目录（`.settings/`、`.classpath`、`.project`、`*.orphan-*`）：不碰
///
/// `keep` 是「本次要链的模块名清单」：single 模式传 `[module]`，flat 传全部模块。
/// 🔴 `OUTPUT_DIR` 必须单独放过：它是影子工程自己的产物目录，既不是模块链接、
/// 也不在模块清单里，按旧逻辑会被 `move_aside` 挪走 —— 而 flat 的每条 src 都声明了
/// `output="shadow-bin/<模块>"`，目录被挪走后 jdt.ls 会报 classpath 无效。
pub(crate) fn sweep_shadow(
    shadow: &Path,
    keep: &[String],
    displaced: &mut Vec<(PathBuf, PathBuf)>,
) -> Result<bool, String> {
    let mut changed = false;
    for e in std::fs::read_dir(shadow)
        .map_err(|e| format!("读取影子目录失败: {e}"))?
        .flatten()
    {
        let p = e.path();
        let Some(name) = p.file_name().map(|n| n.to_string_lossy().into_owned()) else {
            continue;
        };
        if name == OUTPUT_DIR || keep.iter().any(|k| k == &name) {
            continue;
        }
        if is_link(&p) {
            remove_link(&p)?;
            changed = true;
        } else if p.is_dir() && !name.starts_with('.') && !name.contains(ORPHAN_MARK) {
            displaced.push((p.clone(), move_aside(&p)?));
            changed = true;
        }
    }
    Ok(changed)
}

/// 是链接就摘掉，返回是否摘了；不是链接（文件、真目录）一律不碰。
///
/// 对外只暴露「是否摘掉」而不是 `Result`：清理旧目录是一次性打扫，摘不掉就留着
/// 下次再说，不该让整个启动失败。
pub(crate) fn unlink_if_link(p: &Path) -> bool {
    is_link(p) && remove_link(p).is_ok()
}

/// 只摘链接，别的什么都不碰。返回是否有改动。
///
/// 与 [`sweep_shadow`] 的差别：不 `move_aside` 普通目录、不碰文件。调用方不是
/// 「重建一个影子目录」，而是「把一份不再使用的影子目录拆到能删空」——那种场景下
/// 改名挪开只会留下一堆 `.orphan-*`，而真正的实体（`.project`、`shadow-bin/`）
/// 本来就该原样留着，删不删由调用方按「目录空了才删」决定。
pub(crate) fn strip_links(dir: &Path) -> Result<bool, String> {
    let mut changed = false;
    for e in std::fs::read_dir(dir)
        .map_err(|e| format!("读取影子目录失败（{}）: {e}", dir.display()))?
        .flatten()
    {
        changed |= unlink_if_link(&e.path());
    }
    Ok(changed)
}

/// 内容没变就不写：不然 jdt.ls 会每次都重新导入工程。返回是否写了。
pub(super) fn write_if_changed(path: &Path, content: &str) -> Result<bool, String> {
    if std::fs::read_to_string(path).is_ok_and(|old| old == content) {
        return Ok(false);
    }
    std::fs::write(path, content).map_err(|e| format!("写 {} 失败: {e}", path.display()))?;
    Ok(true)
}
