//! 多工程树的**显示集合**：用户显式导入的工程清单，不是依赖闭包、也不是目录扫描。
//!
//! 为什么单独一个模块：树顶要显示哪些工程，判据是「用户在导入弹框里选过哪些工程」
//! （v2，2026-11-24 拍板：不自动扫目录、不读 Eclipse 元数据、不提示导入），而依赖闭包
//! （`eclipse_cp`）的判据是「`.classpath` 里写了哪些 `/X` 引用」。两者回答不同的问题，
//! 混在一起就会回到「换主工程就丢回边」——`newar` 的 `.classpath` 一条 `/X` 都没有，
//! 闭包里只有它自己。
//!
//! 这里只做纯逻辑（输入路径 + 配置，输出 `Vec<LinkedProject>`），IO 与 IPC 在
//! `commands::workspace_cmds::workspace_projects`。`commands::bmf_cmds` 的元数据索引
//! 与写白名单用同一份 `merge`，避免两处口径走偏。
//!
//! 🔴 **没有「当前工程」身份**（v2 拍板）：导入的工程完全同构，树顶无徽标、不排特殊
//! 位置；编译 / SVN / 启动按**焦点文件 / 选中项所属工程**走（见 `svn_cmds::roots_of`、
//! `compile` 的目标 root 入参）。主工程只在未导入任何工程时兜底显示一行。

use std::path::Path;

use crate::config::ProjectMemberConfig;
use crate::eclipse_cp::{self, LinkedOverride, LinkedProject};

/// 工作区目录里的非工程目录。
///
/// 判据忠于 Eclipse：这些是 Eclipse 自己的工作区元数据 / 服务器视图，不是工程。
/// 只用于**导入弹框的候选提示**（`candidates`），不作为成员判据——成员只由
/// `project_members` 决定（v2）。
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

/// 目录名是否算导入候选：直接子目录、含 `.project`、不在黑名单、不是隐藏目录。
///
/// 只服务导入弹框的「候选区」提示——**扫出来不等于导入**，用户不点就不进清单。
pub fn is_candidate(dir_name: &str, dir: &Path) -> bool {
    if dir_name.starts_with('.') || BLACKLIST.contains(&dir_name) {
        return false;
    }
    dir.join(".project").is_file()
}

/// 一条导入候选（弹框候选区用；`imported` 让前端把已导入的置灰）。
pub struct Candidate {
    pub name: String,
    pub path: String,
    /// 是否已在 `project_members` 里（大小写不敏感比路径）。
    pub imported: bool,
}

/// 扫工作区目录，给导入弹框列候选（目录名排序，大小写不敏感——同 Eclipse）。
///
/// `members` 只用来标 `imported`，不参与过滤：已导入的也返回，前端置灰展示。
pub fn candidates(
    workspace: Option<&Path>,
    members: Option<&[ProjectMemberConfig]>,
) -> Vec<Candidate> {
    let Some(ws) = workspace else {
        return Vec::new();
    };
    let Ok(entries) = std::fs::read_dir(ws) else {
        return Vec::new();
    };
    let mut found: Vec<Candidate> = Vec::new();
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let dir = e.path();
        if !dir.is_dir() || !is_candidate(&name, &dir) {
            continue;
        }
        let path = dir.to_string_lossy().into_owned();
        let imported = members.is_some_and(|ms| ms.iter().any(|m| same_root(&m.path, &path)));
        found.push(Candidate {
            name,
            path,
            imported,
        });
    }
    found.sort_by_key(|c| c.name.to_lowercase());
    found
}

/// 合并成显示集合。
///
/// 顺序（决定树顶行的排列，也是用户对「谁在前」的唯一感知）：
/// 1. **闭包条目按原顺序**在前——闭包顺序即类路径顺序，用户熟悉；
/// 2. 用户导入清单（`members`）**按导入顺序**补后（v2：顺序 = 用户导入的先后）；
/// 3. 按工程根去重（大小写不敏感），**闭包赢**（同目录两处都命中时用闭包的名字与来路）；
/// 4. 主工程兜底：清单为空且闭包解析失败时，至少有一行主工程（保证空态可用）。
///
/// 🔴 v2 起**没有**「主工程强制第一」：导入后所有工程同构平等，主工程只在兜底时占位。
///
/// `working_set`：`Some` 时只保留名单里的工程 + 主工程（主工程永远在，否则树是空的）；
/// 名单里匹配不到的名字**当作没配过**，由调用方决定要不要提示。
pub fn merge(
    primary: &Path,
    overrides: &[LinkedOverride],
    members: Option<&[ProjectMemberConfig]>,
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

    // ② 用户导入清单（按导入顺序；目录已消失的成员不占行——展开只会报错，
    //    导入管理卡里会标「目录已不存在」，树保持干净）
    if let Some(ms) = members {
        for m in ms {
            let dir = Path::new(&m.path);
            if !dir.is_dir() {
                continue;
            }
            let key = m.path.replace('\\', "/").to_lowercase();
            if seen.contains(&key) {
                continue;
            }
            seen.push(key);
            out.push(LinkedProject {
                name: m.name.clone(),
                root: Some(m.path.clone()),
                origin: "member".to_string(),
                depth: 0,
                exported: false,
                class_dirs: Vec::new(),
                disabled: false,
                has_classpath: dir.join(".classpath").is_file(),
            });
        }
    }

    // ③ 主工程兜底：清单为空（未初始化）且闭包解析失败时至少有一行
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

    // ④ working set 过滤（None = 全部）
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

    fn members_of(ws: &Path, names: &[&str]) -> Vec<ProjectMemberConfig> {
        names
            .iter()
            .map(|n| ProjectMemberConfig {
                name: n.to_string(),
                path: ws.join(n).to_string_lossy().into_owned(),
            })
            .collect()
    }

    /// v2 主用例：目录里有 `.project` 但**没导入**的工程不显示；
    /// 导入的按导入顺序补在闭包后（v2 删了「主工程强制第一」）。
    #[test]
    fn only_imported_members_show_in_import_order() {
        let (primary, ws) = make_projects(
            "wsp-members",
            &[
                ("newar", true),
                ("EyePortal", true),
                ("pm", true),
                ("db", false),
            ],
        );
        // 只导入 pm 和 EyePortal（顺序即导入先后），db 有 .project 但没导入
        let ms = members_of(&ws, &["pm", "EyePortal"]);
        let out = merge(&primary, &[], Some(&ms), None);
        let names: Vec<&str> = out.iter().map(|p| p.name.as_str()).collect();
        // 主工程兜底（清单里没有它时兜底插入）+ 导入顺序，无强制第一
        assert_eq!(names, vec!["newar", "pm", "EyePortal"]);
        assert_eq!(out[0].origin, "primary");
        assert_eq!(out[1].origin, "member");
        assert_eq!(out[2].origin, "member");
        // 没有 .classpath 的工程照显示，徽标靠 has_classpath 区分
        assert!(out.iter().all(|p| p.has_classpath));
    }

    /// `None` = 未初始化：只有主工程兜底一行（不自动扫目录）。
    #[test]
    fn null_members_shows_primary_only() {
        let (primary, _ws) = make_projects("wsp-null", &[("newar", true), ("EyePortal", true)]);
        let out = merge(&primary, &[], None, None);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].name, "newar");
        assert_eq!(out[0].origin, "primary");
    }

    /// 主工程自己也在导入清单里：不重复占行（闭包赢，保留闭包的名字与来路）。
    #[test]
    fn primary_in_members_does_not_duplicate() {
        let (primary, ws) = make_projects("wsp-dup", &[("newar", true), ("pm", true)]);
        let ms = members_of(&ws, &["pm", "newar"]);
        let out = merge(&primary, &[], Some(&ms), None);
        let names: Vec<&str> = out.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, vec!["newar", "pm"]);
    }

    /// 目录已消失的导入成员不占行（导入管理卡另行标注）。
    #[test]
    fn missing_member_dir_does_not_show() {
        let (primary, ws) = make_projects("wsp-gone", &[("newar", true)]);
        let mut ms = members_of(&ws, &["newar"]);
        // tmp() 会真建目录，拼一个不存在的子路径才是「已消失」
        let ghost = crate::test_support::tmp("wsp-gone-dir").join("no-such-dir");
        let _ = std::fs::remove_dir_all(&ghost);
        ms.push(ProjectMemberConfig {
            name: "ghost".to_string(),
            path: ghost.to_string_lossy().into_owned(),
        });
        let out = merge(&primary, &[], Some(&ms), None);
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
        let ms = members_of(&ws, &["EyePortal", "pm", "db"]);
        let set = vec!["pm".to_string(), "不存在的工程".to_string()];
        let out = merge(&primary, &[], Some(&ms), Some(&set));
        let names: Vec<&str> = out.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, vec!["newar", "pm"]);
    }

    /// 候选扫描：黑名单与隐藏目录不进候选；`imported` 标得对（大小写不敏感）。
    #[test]
    fn candidates_scan_marks_imported_and_skips_blacklist() {
        let (_primary, ws) = make_projects("wsp-cand", &[("newar", true)]);
        for junk in [".metadata", "RemoteSystemsTempFiles", ".hidden", "Servers"] {
            std::fs::create_dir_all(ws.join(junk)).unwrap();
            std::fs::write(ws.join(junk).join(".project"), "<projectDescription/>").unwrap();
        }
        std::fs::create_dir_all(ws.join("EyePortal")).unwrap();
        std::fs::write(ws.join("EyePortal/.project"), "<projectDescription/>").unwrap();
        let ms = members_of(&ws, &["newar"]);
        let found = candidates(Some(&ws), Some(&ms));
        let names: Vec<&str> = found.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, vec!["EyePortal", "newar"]);
        assert!(found.iter().find(|c| c.name == "newar").unwrap().imported);
        assert!(
            !found
                .iter()
                .find(|c| c.name == "EyePortal")
                .unwrap()
                .imported
        );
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
