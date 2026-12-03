//! 「这一次启动加载哪个工程」的解析 + 「依赖在前」的编译顺序（P0 / P1 共用底座）。
//!
//! Eclipse 的 Run Configuration 里有一个显式 **Project** 字段：`EyePortal_Server` 与
//! `pm_Server` 的差别只有它。我们没有——`server_start` / `client_start` 一直硬取
//! `cfg.workspace_root`（本机 = `C:\work\aier\newar`），而 `newar/.classpath` 一条工程
//! 引用都没有 ⇒ 依赖闭包恒等于它自己 ⇒ `pm` 的 16 个类、`EyePortal` 的 2 个类永远在
//! classpath 外。12-03 审计里那 19 个 `ClassNotFoundException` 就是这么来的：不是链路
//! 错了，是根选死了。
//!
//! 放在 `commands/` 而不是 `src/` 根：`build_engine::topo_levels` 是 `pub(super)`，
//! 而编译顺序必须与 NC 模块级排序**共用同一份实现**——另写一份近似解，两处规则迟早
//! 走偏（`graph().projects.reverse()` 在 `A→(B,C), C→B` 这类分叉上就不对）。
//!
//! 这里只有两个纯函数：不碰 `AppState`、不改配置、不读 NC home。

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use crate::config::AppConfig;

/// 路径归一化：Windows 大小写不敏感，配置里 `\` 与 `/` 都可能出现，尾斜杠要容忍。
fn norm(raw: &str) -> String {
    raw.replace('\\', "/").trim_end_matches('/').to_lowercase()
}

/// 这一次启动加载哪个工程。
///
/// `None` = 跟随 `cfg.workspace_root`（旧行为，老配置一条回归路径都不用改）；
/// `Some` = **必须**落在工作区白名单里（闭包 ∪ 导入清单 ∪ 工作区扫描，与
/// `security::path` 同一份口径）。本方案没有放宽任何一条路径规则，只是把「用哪个根」
/// 从常量变成参数。
///
/// 定向失败一律报错、**绝不静默回落** `workspace_root`：静默回落会让「选了 EyePortal
/// 却起了 newar」表现成一切正常，正是上一轮丢 18 个类的同款错误。
pub fn resolve(cfg: &AppConfig, given: Option<&str>) -> Result<PathBuf, String> {
    // 空白串按「没传」处理：配置里留了个空格不该变成「选了一个叫空格的工程」。
    // 只算一次，别在两处各 trim 一遍——那正是「一处改了另一处忘」的温床。
    let given = given.map(str::trim).filter(|s| !s.is_empty());
    let explicit = given.is_some();
    let raw = match given {
        Some(g) => g.to_string(),
        None => cfg
            .workspace_root
            .clone()
            .ok_or_else(|| "尚未选择工作区目录".to_string())?,
    };
    if explicit {
        let want = norm(&raw);
        let allowed = super::workspace_allowlist::allowed_roots_from(cfg);
        if !allowed.iter().any(|r| norm(r) == want) {
            return Err(format!(
                "要启动的工程不在工作区清单里：{raw}。在左侧工程卡里导入它，或改选已导入的工程。"
            ));
        }
    }
    let path = PathBuf::from(&raw);
    if !path.is_dir() {
        return Err(format!("启动工程目录不存在：{raw}"));
    }
    Ok(path)
}

/// 两个路径指同一个目录（Windows 大小写不敏感、`\` 与 `/` 混用都要容忍）。
///
/// 跨工程编译要在「主工程那一轮」才投送，判据就是这条——不能用位置代替：
/// 有环或主工程被覆盖表停用时它不落在末尾，按位置判会把投送放给一个依赖工程。
pub fn same_root(a: &Path, b: &Path) -> bool {
    norm(&a.to_string_lossy()) == norm(&b.to_string_lossy())
}

/// 依赖闭包摊平成「依赖在前」的编译顺序，同时收集「谁被跳过、为什么」。
///
/// 顺序来自 `.classpath` 的真实边 + [`super::build_engine::topo_levels`]（与 NC 模块级
/// 编译同一份实现）。**不按目录名字母序**：20261031 稿 §2.2 实测过 `newar` 的 18 个
/// 同名类会压过 `pm`，按名字排等于把错的产物喂给后面的工程。
///
/// 返回 `(顺序, 说明)`。依赖有环时走 `topo_levels` 的兜底分支（剩余按发现顺序放在
/// 最后一层），说明里会点明——环里只改一个工程时应当单模块编译。
pub fn build_order(
    primary: &Path,
    overrides: &[crate::eclipse_cp::LinkedOverride],
) -> (Vec<PathBuf>, Vec<String>) {
    struct Node {
        key: String,
        name: String,
        path: PathBuf,
    }

    let mut notes: Vec<String> = Vec::new();
    let mut nodes: Vec<Node> = Vec::new();
    for p in crate::eclipse_cp::projects(primary, overrides) {
        if p.disabled {
            notes.push(format!("{} 被覆盖表停用，本次不参与编译", p.name));
            continue;
        }
        let Some(root) = p.root else {
            notes.push(format!(
                "{} 在 .classpath 里声明了但磁盘上找不到，已跳过",
                p.name
            ));
            continue;
        };
        let key = norm(&root);
        if nodes.iter().any(|n| n.key == key) {
            continue;
        }
        nodes.push(Node {
            key,
            name: p.name,
            path: PathBuf::from(root),
        });
    }
    let primary_key = norm(&primary.to_string_lossy());
    if !nodes.iter().any(|n| n.key == primary_key) {
        // 用户明确选了它，覆盖表把它停用了也要编：「停用」是**类路径**的旋钮，不是
        // 「别编译我」。这里静默跳过会表现成「点了编译什么都没发生」。
        let name = primary
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        notes.push(format!("{name} 被覆盖表停用，仍按选择编译它"));
        nodes.insert(
            0,
            Node {
                key: primary_key.clone(),
                name,
                path: primary.to_path_buf(),
            },
        );
    }

    // 工程名 → 下标。依赖条目的名字取自 `.classpath` 的写法（`/newar`），主工程取自
    // 目录名（`ProjectCp::parse`）；两者通常相同，不同时（`newar` 的 `.project` 自称
    // `ar`）目录名要能当别名对上。
    let mut by_name: HashMap<String, usize> = HashMap::new();
    for (i, n) in nodes.iter().enumerate() {
        by_name.entry(n.name.to_ascii_lowercase()).or_insert(i);
        if let Some(dir) = n.path.file_name() {
            by_name
                .entry(dir.to_string_lossy().to_ascii_lowercase())
                .or_insert(i);
        }
    }

    let mut deps: HashMap<String, Vec<String>> = HashMap::new();
    for (i, n) in nodes.iter().enumerate() {
        let mut d: Vec<String> = Vec::new();
        if let Some(cp) = crate::eclipse_cp::ProjectCp::load(&n.path) {
            for r in &cp.refs {
                let Some(&j) = by_name.get(&r.name.to_ascii_lowercase()) else {
                    continue;
                };
                if j == i {
                    continue; // 自引用
                }
                let key = nodes[j].key.clone();
                if !d.contains(&key) {
                    d.push(key);
                }
            }
        }
        deps.insert(n.key.clone(), d);
    }

    let keys: Vec<String> = nodes.iter().map(|n| n.key.clone()).collect();
    let levels = super::build_engine::topo_levels(&keys, &deps);
    let mut by_key: HashMap<&str, &Path> = HashMap::new();
    for n in &nodes {
        by_key.insert(n.key.as_str(), n.path.as_path());
    }
    let mut order: Vec<PathBuf> = Vec::with_capacity(nodes.len());
    for level in &levels {
        for k in level {
            if let Some(p) = by_key.get(k.as_str()) {
                order.push((*p).to_path_buf());
            }
        }
    }
    // 环检测只看最后一层：`topo_levels` 把走不完的节点原序塞在末尾，而正常的最后一层
    // 不会有「依赖同层」的节点。
    if let Some(last) = levels.last() {
        let cyclic = last.iter().any(|k| {
            deps.get(k)
                .map(|d| d.iter().any(|x| last.contains(x)))
                .unwrap_or(false)
        });
        if cyclic {
            notes.push(
                "工程依赖有环：环内按发现顺序编译。只改环里一个工程时请用单模块编译，\
                 别把这轮的先后当依赖顺序"
                    .into(),
            );
        }
    }
    (order, notes)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 造一个最小 Eclipse 工程：目录 + `.classpath`（源码根 `src`、输出 `bin`）。
    fn project(parent: &Path, name: &str, refs: &[(&str, bool)]) -> PathBuf {
        let dir = parent.join(name);
        std::fs::create_dir_all(dir.join("src")).unwrap();
        let mut xml = String::from(
            "<classpath>\n<classpathentry kind=\"src\" path=\"src\"/>\n\
             <classpathentry kind=\"output\" path=\"bin\"/>\n",
        );
        for (r, exported) in refs {
            xml.push_str(&format!(
                "<classpathentry kind=\"src\" path=\"/{r}\" exported=\"{exported}\"/>\n"
            ));
        }
        xml.push_str("</classpath>\n");
        std::fs::write(dir.join(".classpath"), xml).unwrap();
        dir
    }

    fn names(order: &[PathBuf]) -> Vec<String> {
        order
            .iter()
            .map(|p| {
                p.file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_default()
            })
            .collect()
    }

    #[test]
    fn 依赖在前而不是目录名字母序() {
        // 字母序会得到 EyePortal, newar, pm —— 把 pm 排在自己的依赖前面。
        let ws = crate::test_support::tmp("launch-order");
        project(&ws, "newar", &[]);
        project(&ws, "pm", &[("newar", true)]);
        let eye = project(&ws, "EyePortal", &[("pm", true)]);
        let (order, notes) = build_order(&eye, &[]);
        assert_eq!(
            names(&order),
            vec!["newar", "pm", "EyePortal"],
            "notes: {notes:?}"
        );
    }

    #[test]
    fn 环被点明而不是静默给个错顺序() {
        let ws = crate::test_support::tmp("launch-cycle");
        let a = project(&ws, "a", &[("b", true)]);
        project(&ws, "b", &[("a", true)]);
        let (order, notes) = build_order(&a, &[]);
        assert_eq!(order.len(), 2, "环里两个工程都要编，不能少一个");
        assert!(
            notes.iter().any(|n| n.contains("环")),
            "环必须说出来：{notes:?}"
        );
    }

    #[test]
    fn 不选工程时与旧行为完全一致() {
        let ws = crate::test_support::tmp("launch-resolve-default");
        let newar = project(&ws, "newar", &[]);
        let cfg = AppConfig {
            workspace_root: Some(newar.to_string_lossy().to_string()),
            ..Default::default()
        };
        assert_eq!(resolve(&cfg, None).unwrap(), newar);
        // 空白串按「没传」处理，不走白名单校验
        assert_eq!(resolve(&cfg, Some("   ")).unwrap(), newar);
    }

    #[test]
    fn 未导入的兄弟目录报错且不回落() {
        let ws = crate::test_support::tmp("launch-resolve-stray");
        let newar = project(&ws, "newar", &[]);
        let stray = ws.join("stray");
        std::fs::create_dir_all(&stray).unwrap();
        let cfg = AppConfig {
            workspace_root: Some(newar.to_string_lossy().to_string()),
            ..Default::default()
        };
        let err = resolve(&cfg, Some(&stray.to_string_lossy())).unwrap_err();
        assert!(err.contains("不在工作区清单"), "{err}");
        // 主工程自己永远可选（它就是白名单里的第一个）
        assert!(resolve(&cfg, Some(&newar.to_string_lossy())).is_ok());
    }

    #[test]
    fn 没有工作区也不选工程时报错而不是猜一个() {
        let cfg = AppConfig::default();
        assert!(resolve(&cfg, None).is_err());
    }

    /// 守卫：`server_start` / `client_start` 里「启动前编译需要先选择工作区」必须排在
    /// `begin_start` 之前。`begin_start` 会把 `starting` 置真，预留之后直接 return 会让
    /// 状态永久停在「正在启动」——之后每一次启动都报「上一次启动还没完成，请稍候」，
    /// 只有重启应用才恢复。运行时测不出来（要真没工作区 + 真勾了启动前编译），
    /// 所以对着源码断言：校验和预留无关，就没理由占着那个槽。
    #[test]
    fn 启动前编译的前置校验排在预留之前() {
        for (name, src) in [
            ("server_cmds.rs", include_str!("server_cmds.rs")),
            ("client_cmds.rs", include_str!("client_cmds.rs")),
        ] {
            let check = src
                .find("启动前编译需要先选择工作区")
                .unwrap_or_else(|| panic!("{name} 里找不到这条前置校验"));
            let reserve = src
                .find("begin_start(request_id.as_deref())")
                .unwrap_or_else(|| panic!("{name} 里找不到 begin_start"));
            assert!(
                check < reserve,
                "{name}：前置校验排在 begin_start 之后，预留会被漏成永久的 starting"
            );
        }
    }

    #[test]
    fn 同一目录的写法差异不算换工程() {
        // 投送判据就靠它：闭包里给出的路径来自 `.classpath` 字符串，主工程来自命令参数，
        // 两边的大小写与分隔符不一定一致。判错就把投送放给了某个依赖工程。
        assert!(same_root(
            Path::new("C:\\work\\aier\\EyePortal"),
            Path::new("c:/work/aier/eyeportal/")
        ));
        assert!(!same_root(
            Path::new("C:\\work\\aier\\pm"),
            Path::new("C:\\work\\aier\\pminv")
        ));
    }
}
