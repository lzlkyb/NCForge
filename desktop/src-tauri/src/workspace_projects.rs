//! 多工程树的**显示集合**：工作区目录下的工程清单，不是依赖闭包。
//!
//! 为什么单独一个模块：树顶要显示哪些工程，判据是「工作区目录里有哪些带 `.project`
//! 的目录」（Eclipse Package Explorer 的口径），而依赖闭包（`eclipse_cp`）的判据是
//! 「`.classpath` 里写了哪些 `/X` 引用」。两者回答不同的问题，混在一起就会回到
//! 「换主工程就丢回边」——`newar` 的 `.classpath` 一条 `/X` 都没有，闭包里只有它自己。
//!
//! 这里只做纯逻辑（输入路径 + 配置，输出 `Vec<LinkedProject>`），IO 与 IPC 在
//! `commands::workspace_cmds::workspace_projects`。`commands::bmf_cmds` 的元数据索引
//! 与写白名单用同一份 `merge`，避免两处口径走偏。

use std::path::Path;

use crate::eclipse_cp::{self, LinkedOverride, LinkedProject};

/// 工作区目录里的非工程目录。
///
/// 判据忠于 Eclipse：这些是 Eclipse 自己的工作区元数据 / 服务器视图，不是工程。
/// `db` 那种「有 `.project` 的无关 Java 工程」**不在此列**——它就该显示，噪音交给
/// working set 藏，不靠改判据把别人家的工程吞掉。
const BLACKLIST: [&str; 5] = [
    "RemoteSystemsTempFiles",
    "Servers",
    ".metadata",
    ".codegraph",
    ".settings",
];

/// 工作区目录：配置里记了的用配置里的，否则用主工程的父目录。
///
/// 记配置的理由：工程可能被从别处拷贝进来，那时父目录不是工作区，链路会退化成
/// 单工程（首帧显示一行，用户以为功能坏了）。父目录也没有（盘符根）时返回 `None`
/// ——调用方据此退回单工程，而不是报错。
pub fn workspace_dir_of(primary: &Path, configured: Option<&str>) -> Option<std::path::PathBuf> {
    if let Some(dir) = configured.map(str::trim).filter(|s| !s.is_empty()) {
        let p = std::path::PathBuf::from(dir);
        if p.is_dir() {
            return Some(p);
        }
    }
    primary.parent().map(std::path::PathBuf::from)
}

/// 目录名是否算工程候选：直接子目录、含 `.project`、不在黑名单、不是隐藏目录。
pub fn is_candidate(dir_name: &str, dir: &Path) -> bool {
    if dir_name.starts_with('.') || BLACKLIST.contains(&dir_name) {
        return false;
    }
    dir.join(".project").is_file()
}

/// 合并成显示集合。
///
/// 顺序（决定树顶行的排列，也是用户对「谁在前」的唯一感知）：
/// 1. **闭包条目按原顺序**在前——闭包顺序即类路径顺序，用户熟悉；
/// 2. 工作区候选按目录名（大小写不敏感）补后；
/// 3. 按工程根去重（大小写不敏感），**闭包赢**（同目录两处都命中时用闭包的名字与来路）；
/// 4. 主工程强制第一——闭包解析失败返回空时也不能让树没有当前工程。
///
/// `working_set`：`Some` 时只保留名单里的工程 + 主工程（主工程永远在，否则树是空的）；
/// 名单里匹配不到的名字**当作没配过**，由调用方决定要不要提示。
pub fn merge(
    primary: &Path,
    overrides: &[LinkedOverride],
    workspace: Option<&Path>,
    working_set: Option<&[String]>,
) -> Vec<LinkedProject> {
    let mut out: Vec<LinkedProject> = Vec::new();
    let mut seen: Vec<String> = Vec::new();

    // ① 闭包（root 为 null 的条目不占行：目录不在盘上，展开只会报错）
    for p in eclipse_cp::projects(primary, overrides) {
        let Some(root) = p.root.clone() else { continue };
        let key = root.replace('\\', "/").to_lowercase();
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
        out.push(p);
    }

    // ② 工作区候选（目录名排序，大小写不敏感——同 Eclipse Package Explorer）
    if let Some(ws) = workspace {
        if let Ok(entries) = std::fs::read_dir(ws) {
            let mut candidates: Vec<(String, std::path::PathBuf)> = Vec::new();
            for e in entries.flatten() {
                let name = e.file_name().to_string_lossy().into_owned();
                let dir = e.path();
                if !dir.is_dir() || !is_candidate(&name, &dir) {
                    continue;
                }
                candidates.push((name, dir));
            }
            candidates.sort_by_key(|a| a.0.to_lowercase());
            for (name, dir) in candidates {
                let key = dir.to_string_lossy().replace('\\', "/").to_lowercase();
                if seen.contains(&key) {
                    continue;
                }
                seen.push(key);
                out.push(LinkedProject {
                    name,
                    root: Some(dir.to_string_lossy().into_owned()),
                    origin: "workspace".to_string(),
                    depth: 0,
                    exported: false,
                    class_dirs: Vec::new(),
                    disabled: false,
                    has_classpath: dir.join(".classpath").is_file(),
                });
            }
        }
        // 工作区目录读不了（被挪走/没权限）：不当错误，闭包那几行照样显示
    }

    // ③ 主工程兜底：闭包解析失败（目录不可读等）时至少有一行当前工程
    if !out.iter().any(|p| {
        p.root
            .as_deref()
            .is_some_and(|r| same_root(r, &primary.to_string_lossy()))
    }) {
        out.push(LinkedProject {
            name: primary
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| primary.to_string_lossy().into_owned()),
            root: Some(primary.to_string_lossy().into_owned()),
            origin: "primary".to_string(),
            depth: 0,
            exported: false,
            class_dirs: Vec::new(),
            disabled: false,
            has_classpath: primary.join(".classpath").is_file(),
        });
    }

    // ④ 主工程强制第一
    hoist_primary(&mut out, primary);

    // ⑤ working set 过滤（None = 全部）
    if let Some(set) = working_set {
        let keep: Vec<String> = set
            .iter()
            .map(|s| s.trim().to_lowercase())
            .filter(|s| !s.is_empty())
            .collect();
        out.retain(|p| {
            let Some(root) = p.root.as_deref() else {
                return false;
            };
            if same_root(root, &primary.to_string_lossy()) {
                return true;
            }
            let name = std::path::Path::new(root)
                .file_name()
                .map(|n| n.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            keep.contains(&name)
        });
    }
    out
}

/// 主工程挪到第一位（闭包解析失败时也不能让树没有当前工程）。
fn hoist_primary(out: &mut Vec<LinkedProject>, primary: &Path) {
    if let Some(idx) = out.iter().position(|p| {
        p.root
            .as_deref()
            .is_some_and(|r| same_root(r, &primary.to_string_lossy()))
    }) {
        if idx != 0 {
            let p = out.remove(idx);
            out.insert(0, p);
        }
    }
}

/// 工程根比较：Windows 大小写不敏感、分隔符可能混用（与 `resolvableProjects` 同口径）。
///
/// `pub(crate)`：`commands::bmf_cmds::roots()` 要把「主工程」从合并结果里认出来，
/// 那边的判据必须和这里逐字相同——两处各写一份规范化，迟早对不上。
pub(crate) fn same_root(a: &str, b: &str) -> bool {
    a.replace('\\', "/").trim_end_matches('/').to_lowercase()
        == b.replace('\\', "/").trim_end_matches('/').to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 在临时目录下建若干「工程」（含 `.project`，可选 `.classpath`），返回主工程路径。
    fn make_projects(
        tag: &str,
        names: &[(&str, bool)],
    ) -> (std::path::PathBuf, std::path::PathBuf) {
        let ws = crate::test_support::tmp(tag);
        for (name, with_cp) in names {
            let p = ws.join(name);
            std::fs::create_dir_all(&p).unwrap();
            std::fs::write(p.join(".project"), "<projectDescription/>").unwrap();
            if *with_cp {
                std::fs::write(p.join(".classpath"), "<classpath/>").unwrap();
            }
        }
        let primary = ws.join(names[0].0);
        (primary, ws)
    }

    /// 主工程的 `.classpath` 里没有任何 `/X` 引用 ⇒ 闭包只有它自己，
    /// 但工作区候选必须全部补上（本需求的回归测试）。
    #[test]
    fn workspace_candidates_fill_in_when_closure_is_single() {
        let (primary, ws) = make_projects(
            "wsp-fill",
            &[
                ("newar", true),
                ("EyePortal", true),
                ("pm", true),
                ("db", false),
            ],
        );
        let out = merge(&primary, &[], Some(&ws), None);
        let names: Vec<&str> = out.iter().map(|p| p.name.as_str()).collect();
        // 主工程第一，其余按目录名（大小写不敏感）
        assert_eq!(names, vec!["newar", "db", "EyePortal", "pm"]);
        assert_eq!(out[0].origin, "primary");
        // 没有 .classpath 的工程照显示，徽标靠 has_classpath 区分
        assert!(!out.iter().find(|p| p.name == "db").unwrap().has_classpath);
        assert!(
            out.iter()
                .find(|p| p.name == "EyePortal")
                .unwrap()
                .has_classpath
        );
        assert_eq!(out[2].origin, "workspace");
    }

    /// 黑名单与隐藏目录不进候选；`.metadata` / `RemoteSystemsTempFiles` 是 Eclipse 自己的。
    #[test]
    fn blacklist_and_hidden_dirs_are_skipped() {
        let (primary, ws) = make_projects("wsp-black", &[("newar", true)]);
        for junk in [".metadata", "RemoteSystemsTempFiles", ".hidden", "Servers"] {
            std::fs::create_dir_all(ws.join(junk)).unwrap();
            std::fs::write(ws.join(junk).join(".project"), "<projectDescription/>").unwrap();
        }
        let out = merge(&primary, &[], Some(&ws), None);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].name, "newar");
    }

    /// working set：只留名单里的 + 主工程；名单匹配不到的名字当作没配过（不报错）。
    #[test]
    fn working_set_filters_but_keeps_primary() {
        let (primary, ws) = make_projects(
            "wsp-set",
            &[
                ("newar", true),
                ("EyePortal", true),
                ("pm", true),
                ("db", true),
            ],
        );
        let set = vec!["pm".to_string(), "不存在的工程".to_string()];
        let out = merge(&primary, &[], Some(&ws), Some(&set));
        let names: Vec<&str> = out.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, vec!["newar", "pm"]);
    }

    /// 工作区目录不存在（工程被挪走等）时不能 panic，退回「只有主工程」。
    #[test]
    fn missing_workspace_dir_falls_back_to_primary_only() {
        let (primary, _ws) = make_projects("wsp-missing", &[("newar", true)]);
        let gone = crate::test_support::tmp("wsp-gone");
        let _ = std::fs::remove_dir_all(&gone);
        let out = merge(&primary, &[], Some(&gone), None);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].name, "newar");
    }

    /// `workspace_dir_of`：配置优先；配置指向不存在的目录时回落父目录。
    #[test]
    fn workspace_dir_prefers_configured_then_parent() {
        let (primary, ws) = make_projects("wsp-dir", &[("newar", true)]);
        assert_eq!(
            workspace_dir_of(&primary, None),
            primary.parent().map(std::path::PathBuf::from)
        );
        let bogus = crate::test_support::tmp("wsp-bogus");
        let _ = std::fs::remove_dir_all(&bogus);
        assert_eq!(
            workspace_dir_of(&primary, Some(&bogus.to_string_lossy())),
            primary.parent().map(std::path::PathBuf::from)
        );
        assert_eq!(
            workspace_dir_of(&primary, Some(&ws.to_string_lossy())),
            Some(ws)
        );
    }

    /// 工程根比较口径：大小写、分隔符、尾斜杠都不该造成「同一工程算两个」。
    #[test]
    fn same_root_ignores_case_separator_and_trailing_slash() {
        assert!(same_root("C:\\work\\aier\\newar", "c:/work/aier/newar"));
        assert!(same_root("C:\\work\\aier\\newar\\", "C:/work/aier/newar"));
        assert!(!same_root(
            "C:\\work\\aier\\newar",
            "C:\\work\\aier\\newar2"
        ));
    }
}
