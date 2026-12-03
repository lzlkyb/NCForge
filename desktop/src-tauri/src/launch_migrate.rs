//! 工程级 → 工作区级的启动配置迁移（一次性）。
//!
//! 为什么单独一个文件：`launch_config.rs` 的生产段已经贴着 600 行红线（体量门禁），
//! 而这段是「升级兼容」，与配置模型本身无关——它的生命周期只有一次。
//!
//! 背景见 `commands::launch_config_cmds::store_root`：v2 F16 把配置按工程存
//! （`<工程根>/.ncforge/launches.json`），配上 `projectRoot` 字段之后出现「A 的配置说
//! 启动 B」的自指矛盾，而读它的两条路（服务抽屉读焦点工程、开始开发读会话根）必然
//! 分叉。改成工作区级之后，老文件必须并过来，否则升级后配置整片消失。

use std::path::{Path, PathBuf};

use crate::launch_config::{self, LaunchConfig, LaunchConfigFile};

/// 把工程级的旧配置并进工作区级，返回（迁入条数, 说明）。`None` = 不需要迁移。
///
/// **只在工作区级文件不存在时做**。存在就一个字都不碰——否则用户删掉的配置会被
/// 老文件在下一次启动时「复活」，那比不迁移更难理解。
///
/// 为什么不静默跳过：升级前存的配置升级后整片消失，症状是「我什么都没干，配置全没了」。
/// 迁入条数由调用方作为 note 说出去。
///
/// 合并规则：
/// - **多于一个来源时所有条目统一加 `<工程名> · ` 前缀**。只给后来者加会留下
///   「日常」与「pm · 日常」并存，前一条看不出属于哪个工程——而那正是按工程存时
///   唯一能区分它们的信息。单个来源保持原名（没有歧义）；
/// - id 撞了加工程名前缀（各工程各有一份 id 空间）；
/// - 一个来源都读不到 ⇒ `None`，**不创建空文件**（否则下次判定就以为迁移过了）。
///
/// 🔴 调用方必须在 `AppState::launch_config_write` 写锁内调用（见
/// `AppState::migrate_launch_configs`）：两个「首次调用」并发时各自算一遍合并结果，
/// 后写的会覆盖先写的，而先写的那次可能已经被 `update_launch_configs` 加过新配置。
pub fn migrate_from_projects(
    dir: &Path,
    sources: &[(String, PathBuf)],
) -> Result<Option<(usize, Vec<String>)>, String> {
    if launch_config::config_path(dir).is_file() {
        return Ok(None);
    }
    let mut notes = Vec::new();
    let mut gathered: Vec<(String, Vec<LaunchConfig>)> = Vec::new();
    for (name, root) in sources {
        if !root.is_dir() || !launch_config::config_path(root).is_file() {
            continue;
        }
        let (file, read_notes) = launch_config::load_with_notes(root);
        for note in read_notes {
            notes.push(format!("[{name}] {note}"));
        }
        if !file.configs.is_empty() {
            gathered.push((name.clone(), file.configs));
        }
    }
    let multi = gathered.len() > 1;
    let mut merged = LaunchConfigFile::new();
    for (name, configs) in gathered {
        for mut config in configs {
            if multi {
                config.name = format!("{name} · {}", config.name);
            }
            if merged.configs.iter().any(|c| c.id == config.id) {
                config.id = format!("{name}:{}", config.id);
            }
            // 兜底：来源重名 / 前缀后仍撞（单个来源内部已由 load_with_notes 滤过）
            if merged
                .configs
                .iter()
                .any(|c| c.name.eq_ignore_ascii_case(&config.name))
            {
                let base = config.name.clone();
                let mut seq = 2;
                while merged
                    .configs
                    .iter()
                    .any(|c| c.name.eq_ignore_ascii_case(&format!("{base} ({seq})")))
                {
                    seq += 1;
                }
                config.name = format!("{base} ({seq})");
            }
            merged.configs.push(config);
        }
    }
    if merged.configs.is_empty() {
        return Ok(None);
    }
    let count = merged.configs.len();
    launch_config::save(dir, &merged)?;
    Ok(Some((count, notes)))
}
