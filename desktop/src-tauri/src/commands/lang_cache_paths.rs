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
///
/// v3（2026-11-28）：索引从「按工程根」改成「按工作区目录」。一个 jdt.ls 实例现在
/// 服务整个工作区的多个工程（兄弟工程经 `didChangeWorkspaceFolders` 并入），
/// 而 `-data` 是 Equinox 工作区、只能有一个进程用——按根分目录等于「每并一个工程
/// 就换一份索引」，并进来的工程全部要重新导入。旧目录不再命中，由 LRU 淘汰。
const DATA_LAYOUT: u32 = 3;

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
/// 指纹覆盖**工作区目录**、NC home、jdt.ls 目录（含版本）、形态与版式号：任一变化都换新目录，
/// 旧的不再被读到。NC home 里 jar 增减不在指纹里——影子工程的 .classpath 每次启动都重生成，
/// jdt.ls 自己会按新的类路径重新解析。
///
/// 🔴 指纹里**不能有工程根**：一个实例服务整个工作区的多个工程，按根分目录会让
/// 每并一个兄弟工程就换一份 Equinox 工作区 ⇒ 已导入的工程全部重导（v2 时按根分，
/// 实测「切回旧工程等于从头索引」；v3 改成按工作区）。
/// 🔴 指纹里**不能有 module**：flat 形态下一个实例覆盖全工作区，按模块分目录会让每个模块
/// 各自冷导一次全工作区（实测 3~6 分钟），比按模块切工程还慢。`shadow` 参与指纹是因为
/// flat 与 single 的工程形态不同，jdt.ls 会按旧 `.classpath` 缓存工程结构，必须换目录重导。
///
/// `scope` 传**工作区目录**（不是某个工程根）：见 `lang_cmds::workspace_of`。
pub(super) fn data_dir_for(
    base: &Path,
    scope: &Path,
    nc_home: &Path,
    ls_dir: &Path,
    shadow: ShadowMode,
) -> PathBuf {
    let key = stable_hash(&[
        &DATA_LAYOUT.to_string(),
        &scope.to_string_lossy(),
        nc_home.to_string_lossy().as_ref(),
        ls_dir.to_string_lossy().as_ref(),
        shadow.as_str(),
    ]);
    base.join("jdtls-ws")
        .join(format!("{}-{key:016x}", dir_label(scope)))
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

/// 旧版本共用一份的那些东西：`jdtls-data`、`last-module.txt`，以及按根分之前的
/// `jdtls-stderr.log` / `jdtls-config/`。新版全带 hash 后缀，旧的成了孤儿，顺手清掉
/// （只会发生一次）。
///
/// 可以安全递归删：这几个目录里没有 junction（equinox 只往里写自己的配置文件）。
pub(super) fn remove_legacy_data(base: &Path) {
    let legacy = base.join("jdtls-data");
    if plain_dir(&legacy) {
        let _ = std::fs::remove_dir_all(&legacy);
    }
    let _ = std::fs::remove_file(base.join("last-module.txt"));
    let _ = std::fs::remove_file(base.join("jdtls-stderr.log"));
    let old_cfg = base.join("jdtls-config");
    if plain_dir(&old_cfg) {
        let _ = std::fs::remove_dir_all(&old_cfg);
    }
}

/// 影子目录按归属根分：`<base>/shadow-roots/<根名>-<hash16>`。
///
/// 🔴 必须按根分（v2 B8）：共用一份时，两个实例的同名录目 junction 会互相踩——
/// `sweep_shadow` 摘掉别个实例刚链的目录、`ensure_link` 把同一个影子模块指向另一个
/// 工程的真实目录，两种都是静默 corruption（补全指向错的源码，且没有任何报错）。
/// 命名风格与 `data_dir_for` 一致：末段给人看，指纹才作数。
///
/// 🔴 父目录必须是 `shadow-roots`，**不能**塞进旧的 `shadow/`。清理旧目录的
/// [`remove_legacy_shadow`] 认的就是 `base/shadow`——本版目录放在它里面时，启动第二个
/// 实例（或任何一次 launch）都会把别的工程正在用的影子工程整棵摘掉：那个实例的
/// 补全/诊断/跳转从此静默失效，而且不会自愈（`start_blocking` 见实例还活着就复用，
/// 不会重新 prepare）。B8 首版就是这么写的。
pub(super) fn shadow_dir_for(base: &Path, root: &Path) -> PathBuf {
    let key = stable_hash(&[&root.to_string_lossy()]);
    base.join("shadow-roots")
        .join(format!("{}-{key:016x}", dir_label(root)))
}

/// 名字像「按根分」的目录（`<根名>-<16 位十六进制>`）——只用来认 B8 首版留下的目录。
fn looks_root_scoped(name: &str) -> bool {
    let Some((_, hash)) = name.rsplit_once('-') else {
        return false;
    };
    hash.len() == 16 && hash.bytes().all(|b| b.is_ascii_hexdigit())
}

/// 清理旧版的影子目录（B8 之前只有一份，`<base>/shadow/<模块名>` 直接是链接）。
///
/// **只摘链接，不删实体**：里面的 junction 指向用户源码，`remove_dir_all` 会顺着链接
/// 删到工作副本（`shadow` 模块的整条纪律都建立在这条上）。摘完链接后目录通常还剩
/// `.project` / `.classpath` / `shadow-bin/`，所以「删空才删目录」——剩下的留给用户，
/// 或者下次被新的覆盖。
///
/// 顺带收拾 B8 首版留下的 `<base>/shadow/<根名>-<hash16>/`（那时新目录被建在旧目录
/// 里面）：这些纯属派生数据，同样只摘链接、删空才删。**绝不能**对 `shadow/` 本身做
/// `remove_dir_all`——那会把正在跑的另一工程的影子工程一起带走。
pub(super) fn remove_legacy_shadow(base: &Path) {
    let legacy = base.join("shadow");
    if !legacy.is_dir() {
        return;
    }
    let Ok(rd) = std::fs::read_dir(&legacy) else {
        return;
    };
    for e in rd.flatten() {
        let p = e.path();
        let name = p
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        // 旧版直接挂在 shadow/ 下的模块链接：摘掉即可（目标目录原样不动）
        if shadow::unlink_if_link(&p) {
            continue;
        }
        if p.is_dir() && looks_root_scoped(&name) {
            let _ = shadow::strip_links(&p);
            let _ = std::fs::remove_dir(&p);
        }
    }
    // 空了才删：有实体残留（shadow-bin/、备份展开的副本）时保守留着
    let _ = std::fs::remove_dir(&legacy);
}
