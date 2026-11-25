//! 代码智能的磁盘布局：索引缓存目录、影子工程目录，以及「按根分、按最近使用淘汰」那套规则。
//!
//! 从 `lang_cmds` 拆出来（v2 B8 体量门禁）。这里只有路径计算与目录清理，不碰任何
//! 语言服务状态——`lang_cmds::launch` 拿到 `data_dir` / `shadow_dir` 之后才去起进程。
//!
//! 🔴 B8（多实例）后两者都**按归属根分**：两个工程各有一份索引缓存、各有一个影子工程。
//! 共用的后果是静默 corruption（见 `shadow_dir_for` 的注释）。

use std::path::{Path, PathBuf};

use crate::config::ShadowMode;
use crate::shadow;

/// jdt.ls 工作区缓存的版式号：目录规则变了就加一，旧缓存自然不再命中、随后被淘汰。
///
/// v2（2026-11-21）：数据目录从「按模块」改成「按工作区」——flat 形态下一个实例覆盖
/// 全工作区，索引本来就只该有一份。旧目录（v1，名字里带模块）不再命中，靠
/// `touch_and_prune` 的 LRU 自然淘汰。
const DATA_LAYOUT: u32 = 2;

/// 最多保留几个「工程 + 形态」的索引缓存。
///
/// 一份大约百 MB 级。原来是 4 份，按「同时跟两个工程」估的；实际现场是顾问手上
/// 三个工程（开发 / 测试 / 生产各一份代码）乘两三个模块，4 份会在切回第一个工程时
/// 把它挤掉，等于每次切回去都从头索引。8 份约 800 MB，且现在有
/// `lang_cache_clear` 可以一键腾空间——宁可多留，也不要让「切回旧工程」变成重活。
pub(super) const DATA_KEEP: usize = 8;

/// 缓存目录里记「最近一次使用时间」的文件（内容是毫秒时间戳）。
pub(super) const DATA_STAMP: &str = ".ncforge-used";

/// FNV-1a：稳定、不随 Rust 版本变化（`DefaultHasher` 不保证这一点）。
/// 路径先转小写：Windows 上 `C:\Work` 与 `c:\work` 是同一个目录。
pub(super) fn stable_hash(parts: &[&str]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for p in parts {
        for b in p.to_lowercase().bytes().chain(std::iter::once(0)) {
            h ^= u64::from(b);
            h = h.wrapping_mul(0x0100_0000_01b3);
        }
    }
    h
}

/// 目录名里给人看的那一段：根目录末段，非字母数字换下划线，最多 40 字符。
/// 纯装饰——真正区分目录的是后面的指纹。
fn dir_label(root: &Path) -> String {
    let name = root
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    name.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .take(40)
        .collect()
}

/// 工作区的 jdt.ls 缓存目录：`<base>/jdtls-ws/<工作区名>-<指纹>`。
///
/// 指纹覆盖工作区根、NC home、jdt.ls 目录（含版本）、形态与版式号：任一变化都换新目录，
/// 旧的不再被读到。NC home 里 jar 增减不在指纹里——影子工程的 .classpath 每次启动都重生成，
/// jdt.ls 自己会按新的类路径重新解析。
///
/// 🔴 指纹里**不能有 module**：flat 形态下一个实例覆盖全工作区，按模块分目录会让每个模块
/// 各自冷导一次全工作区（实测 3~6 分钟），比按模块切工程还慢。`shadow` 参与指纹是因为
/// flat 与 single 的工程形态不同，jdt.ls 会按旧 `.classpath` 缓存工程结构，必须换目录重导。
pub(super) fn data_dir_for(
    base: &Path,
    root: &Path,
    nc_home: &Path,
    ls_dir: &Path,
    shadow: ShadowMode,
) -> PathBuf {
    let key = stable_hash(&[
        &DATA_LAYOUT.to_string(),
        &root.to_string_lossy(),
        nc_home.to_string_lossy().as_ref(),
        ls_dir.to_string_lossy().as_ref(),
        shadow.as_str(),
    ]);
    base.join("jdtls-ws")
        .join(format!("{}-{key:016x}", dir_label(root)))
}

pub(super) fn now_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

/// 是不是可以放心递归删除的普通目录：符号链接与 junction 一律不碰
/// （`symlink_metadata` 不跟随链接，junction 在 Windows 上也报成符号链接）。
pub(super) fn plain_dir(p: &Path) -> bool {
    std::fs::symlink_metadata(p).is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink())
}

/// 给本次用的缓存打上「刚用过」，再把同级里最久没用的删到只剩 `keep` 份。
/// 正在用的这份永远不删。缓存目录里只有 jdt.ls 自己写的文件，没有 junction。
pub(super) fn touch_and_prune(current: &Path, keep: usize, now: u128) {
    let _ = std::fs::write(current.join(DATA_STAMP), now.to_string());
    let Some(parent) = current.parent() else {
        return;
    };
    let Ok(rd) = std::fs::read_dir(parent) else {
        return;
    };
    let mut others: Vec<(u128, PathBuf)> = rd
        .flatten()
        .map(|e| e.path())
        .filter(|p| p != current && plain_dir(p))
        .map(|p| {
            let used = std::fs::read_to_string(p.join(DATA_STAMP))
                .ok()
                .and_then(|s| s.trim().parse().ok())
                .unwrap_or(0);
            (used, p)
        })
        .collect();
    others.sort_by_key(|o| std::cmp::Reverse(o.0));
    for (_, p) in others.into_iter().skip(keep.saturating_sub(1)) {
        let _ = std::fs::remove_dir_all(&p);
    }
}

/// 旧版本只有一份的 `jdtls-data` 与 `last-module.txt`：新版不再用，顺手清掉（只会发生一次）。
pub(super) fn remove_legacy_data(base: &Path) {
    let legacy = base.join("jdtls-data");
    if plain_dir(&legacy) {
        let _ = std::fs::remove_dir_all(&legacy);
    }
    let _ = std::fs::remove_file(base.join("last-module.txt"));
}

/// 影子目录按归属根分：`<base>/shadow/<根名>-<hash16>`。
///
/// 🔴 必须按根分（v2 B8）：共用一份时，两个实例的同名录目 junction 会互相踩——
/// `sweep_shadow` 摘掉别个实例刚链的目录、`ensure_link` 把同一个影子模块指向另一个
/// 工程的真实目录，两种都是静默 corruption（补全指向错的源码，且没有任何报错）。
/// 命名风格与 `data_dir_for` 一致：末段给人看，指纹才作数。
pub(super) fn shadow_dir_for(base: &Path, root: &Path) -> PathBuf {
    let key = stable_hash(&[&root.to_string_lossy()]);
    base.join("shadow")
        .join(format!("{}-{key:016x}", dir_label(root)))
}

/// 旧版共用的 `shadow/`（无 hash 后缀）：多实例起按根分，旧目录成了孤儿。
/// 先摘 junction 再删（junction 不跟随，见 `shadow::sweep_shadow`）。
pub(super) fn remove_legacy_shadow(base: &Path) {
    let legacy = base.join("shadow");
    if !legacy.is_dir() {
        return;
    }
    let mut displaced = Vec::new();
    let _ = shadow::sweep_shadow(&legacy, &[], &mut displaced);
    if plain_dir(&legacy) {
        let _ = std::fs::remove_dir_all(&legacy);
    }
}
