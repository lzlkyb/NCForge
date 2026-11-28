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

use std::path::{Path, PathBuf};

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

/// 把目录选择器的结果收敛成一个**工程根**。
///
/// 用户常常选的是 Eclipse 工作区目录（`C:\work\aier`），而不是里面某个工程目录。
/// 直接拿它当 `workspace_root` 会出两个静默错误：
/// 1. `compile::module_of` = 根下第一级目录 ⇒ `aierhh` / `pm` 这些**工程**会被当成
///    NC 模块，编译与诊断的模块名全错；
/// 2. 索引 / 启动 / 调试按这个根解析，找不到 `.project` 与 `.classpath`。
///
/// 规则（确定性、可复跑）：
/// - 目录自身含 `.project` ⇒ 原样返回（它就是工程）；
/// - 否则扫**直接子目录**里的 Eclipse 工程（复用 `candidates` 的判据：排除
///   `.metadata` / `Servers` 等 Eclipse 自带目录与隐藏目录）；
/// - 优先选与「上一个会话根」同名的那个（从 `newar` 切到工作区目录时保持不变）；
/// - 否则按目录名小写字典序取第一个；
/// - 一个候选都没有 ⇒ 明确报错，绝不悄悄把工作区目录当工程用。
///
/// 不动 `cfg.workspace_dir`：那是用户可显式配置的锚，且自动挑中工程的父目录通常
/// 就等于用户所选目录（`workspace_dir_of` 的默认推导），写回反而会覆盖用户配置。
pub fn pick_workspace_root(dir: &Path, previous: Option<&Path>) -> Result<PathBuf, String> {
    if dir.join(".project").is_file() {
        return Ok(dir.to_path_buf());
    }
    let found = candidates(Some(dir), None);
    if found.is_empty() {
        return Err(format!(
            "所选目录不是工程目录（没有 .project），其下也没有可打开的子工程：{}\n请选择含 .project 的工程目录，或选择包含工程的工作区目录。",
            dir.display()
        ));
    }
    let prev = previous
        .and_then(|p| p.file_name())
        .map(|n| n.to_string_lossy().to_lowercase());
    let chosen = prev
        .as_deref()
        .and_then(|n| found.iter().find(|c| c.name.to_lowercase().as_str() == n))
        .unwrap_or(&found[0]);
    Ok(PathBuf::from(&chosen.path))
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
///
/// `workspace`：工作区目录（Eclipse 的 workspace，通常 = 主工程父目录）。只在
/// `members == None` 时用：**自动扫描该目录下全部含 `.project` 的工程**并纳入显示集合。
/// 🔴 2026-11-27 推翻 v2「不自动导入、零自动」口径：用户要的是 Eclipse 那种
/// 「打开 workspace 就看到全部工程」。清单为 `None` 表示「还没被用户编辑过」⇒ 自动全量；
/// 一旦用户在导入弹框里保存过（哪怕是空表），就按显式清单走——这就是「默认全选、
/// 可取消勾选」的排除法，落盘语义仍然是全量替换，没有第二套语义。
pub fn merge(
    primary: &Path,
    overrides: &[LinkedOverride],
    members: Option<&[ProjectMemberConfig]>,
    working_set: Option<&[String]>,
    workspace: Option<&Path>,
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

    // ② 显示集合：显式导入清单优先；清单为 `None` ⇒ 自动扫描工作区目录。
    //
    // 目录已消失的成员不占行——展开只会报错，导入管理卡里会标「目录已不存在」，树保持干净。
    // 自动扫描同理只认盘上还在的目录（`candidates` 本身就只返回真实子目录）。
    //
    // 🔴 自动分支的 origin 也记 `member`：语义就是「工作区成员」，不引入第三档，
    // 徽标（`projectBadgeOf`）无需跟着改。主工程若被自动扫进来同样是 `member`——
    // v2 起没有「当前工程」身份，兜底行只在工作区目录不可用时才出现。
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
            out.push(member_project(
                m.name.clone(),
                m.path.clone(),
                dir.join(".classpath").is_file(),
            ));
        }
    } else if let Some(ws) = workspace {
        for c in candidates(Some(ws), None) {
            // 先把判据算成 bool 再交出 `c.path` 的所有权（否则 `dir` 的借用还没结束）
            let has_classpath = Path::new(&c.path).join(".classpath").is_file();
            if !Path::new(&c.path).is_dir() {
                continue;
            }
            let key = c.path.replace('\\', "/").to_lowercase();
            if seen.contains(&key) {
                continue;
            }
            seen.push(key);
            out.push(member_project(c.name, c.path, has_classpath));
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

/// 一条「工作区成员」工程行（显式导入与自动扫描共用，避免两处各写一份字段）。
///
/// `has_classpath` 由调用方算好传进来：调用点手里只有字符串路径，
/// 传 `&Path` 会让「借用未结束」和「所有权已交出」撞在一起（E0505）。
fn member_project(name: String, path: String, has_classpath: bool) -> LinkedProject {
    LinkedProject {
        name,
        root: Some(path),
        origin: "member".to_string(),
        depth: 0,
        exported: false,
        class_dirs: Vec::new(),
        disabled: false,
        has_classpath,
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
        let out = merge(&primary, &[], Some(&ms), None, None);
        let names: Vec<&str> = out.iter().map(|p| p.name.as_str()).collect();
        // 主工程兜底（清单里没有它时兜底插入）+ 导入顺序，无强制第一
        assert_eq!(names, vec!["newar", "pm", "EyePortal"]);
        assert_eq!(out[0].origin, "primary");
        assert_eq!(out[1].origin, "member");
        assert_eq!(out[2].origin, "member");
        // 没有 .classpath 的工程照显示，徽标靠 has_classpath 区分
        assert!(out.iter().all(|p| p.has_classpath));
    }

    /// `None` 清单 + **没给工作区目录**：只有主工程兜底一行。
    ///
    /// 自动扫描是「清单为 None 且工作区目录可用」才生效（见
    /// `null_members_scans_workspace`）；工作区推不出来时仍必须给出一行，
    /// 否则树是空的。
    #[test]
    fn null_members_without_workspace_shows_primary_only() {
        let (primary, _ws) = make_projects("wsp-null", &[("newar", true), ("EyePortal", true)]);
        let out = merge(&primary, &[], None, None, None);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].name, "newar");
        assert_eq!(out[0].origin, "primary");
    }

    /// 🔴 2026-11-27 新口径：清单为 `None` 且工作区目录可用 ⇒ **自动扫描全部工程**。
    ///
    /// 这是「Eclipse 打开 workspace 就看到所有工程」的实现点。用户真机场景：
    /// `C:\work\aier` 下 8 个含 `.project` 的目录，清单一栏为 null ⇒ 树顶直接 8 行，
    /// 不需要先进设置页逐个勾选。
    #[test]
    fn null_members_scans_workspace() {
        let (primary, ws) = make_projects(
            "wsp-auto",
            &[
                ("newar", true),
                ("EyePortal", true),
                ("pm", true),
                ("aiertest", false),
            ],
        );
        let out = merge(&primary, &[], None, None, Some(&ws));
        let names: Vec<&str> = out.iter().map(|p| p.name.as_str()).collect();
        // 闭包先给 newar，自动扫描按目录名补其余（大小写不敏感序），主工程不重复占行
        assert_eq!(names, vec!["newar", "aiertest", "EyePortal", "pm"]);
        // 自动扫进来的条目都记 member（不引入第三档 origin，徽标逻辑不用改）
        assert_eq!(out[0].origin, "primary");
        assert!(out[1..].iter().all(|p| p.origin == "member"));
        assert!(out[1..]
            .iter()
            .all(|p| p.has_classpath == (p.name != "aiertest")));
    }

    /// 主工程自己也在导入清单里：不重复占行（闭包赢，保留闭包的名字与来路）。
    #[test]
    fn primary_in_members_does_not_duplicate() {
        let (primary, ws) = make_projects("wsp-dup", &[("newar", true), ("pm", true)]);
        let ms = members_of(&ws, &["pm", "newar"]);
        let out = merge(&primary, &[], Some(&ms), None, None);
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
        let out = merge(&primary, &[], Some(&ms), None, None);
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
        let out = merge(&primary, &[], Some(&ms), Some(&set), None);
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

    /// 目录选择器选到工作区目录时自动收敛到子工程；选中的本身就是工程则原样返回。
    #[test]
    fn pick_workspace_root_resolves_workspace_dir() {
        let (primary, ws) = make_projects(
            "wsp-pick",
            &[("newar", true), ("aierhh", true), ("pm", true)],
        );
        // 1. 选中的就是工程 → 原样
        assert_eq!(pick_workspace_root(&primary, None).unwrap(), primary);
        // 2. 选工作区目录 + 上一个会话根是 newar → 保持 newar（不无故换工程）
        assert_eq!(pick_workspace_root(&ws, Some(&primary)).unwrap(), primary);
        // 3. 没有上一个根 → 按目录名字典序（aierhh < newar < pm）
        assert_eq!(pick_workspace_root(&ws, None).unwrap(), ws.join("aierhh"));
    }

    /// 黑名单 / 隐藏目录不算子工程；一个候选都没有必须明确报错，不能把工作区
    /// 目录悄悄当工程用（否则 `module_of` 会把这些目录当成 NC 模块）。
    #[test]
    fn pick_workspace_root_rejects_dir_without_projects() {
        let empty = crate::test_support::tmp("wsp-pick-empty");
        let _ = std::fs::remove_dir_all(&empty);
        std::fs::create_dir_all(&empty).unwrap();
        for junk in [".metadata", "Servers", ".hidden"] {
            let d = empty.join(junk);
            std::fs::create_dir_all(&d).unwrap();
            std::fs::write(d.join(".project"), "<projectDescription/>").unwrap();
        }
        let err = pick_workspace_root(&empty, None).unwrap_err();
        assert!(err.contains("不是工程目录"), "{err}");
    }
}
