//! 版本控制页的纯逻辑：忽略规则、状态字母、按模块分组。
//!
//! 放在这里而不是命令层的理由：这三件事**不碰 IO、不碰 tauri**，可以直接单测。
//! 真实工作副本里 12757 个条目只有 28 处真改动，其余全是 `classes/`、`.nc-compile`、
//! `*.mine` 这类噪音——过滤规则写错的表现是「改动列表混进几百行构建产物」，
//! 靠肉眼在界面上看是发现不了的，只能靠测试盯住。

use std::path::Path;

/// 桥返回的一条原始状态。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct RawEntry {
    /// 绝对路径（桥给的是 `File.getPath()`，Windows 反斜杠）。
    pub path: String,
    /// SVNKit 的状态名：modified / added / deleted / unversioned / conflicted / missing …
    pub status: String,
    /// 工作副本里的版本号，未纳管为 -1。
    #[serde(default)]
    pub revision: i64,
    /// 是否目录（未纳管目录不展开，只给一行）。
    #[serde(default)]
    pub dir: bool,
}

/// 给前端的一条改动。
///
/// `rename_all` 必须与 `commands/svn_cmds.rs` 的 DTO 一致：这些 struct 直接嵌在
/// `StatusResult.changes` 里序列化，不带 camelCase 就会把 `is_dir` 原样吐给前端，
/// 而前端 TS 类型写的是 `isDir`（2026-11-04 实测：目录过滤、目录提示、审查进度
/// 分母全都静默失效）。
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeItem {
    /// 绝对路径，前端点开文件、算 diff 都用它。
    pub path: String,
    /// 相对工作区根，正斜杠。
    pub rel: String,
    /// 所属模块（工作区下的第一段目录），根目录下的文件为「根目录」。
    pub module: String,
    /// 所属工程的工作副本根（v2 多工程：按工程分组、流式合盒都靠它）。
    ///
    /// 同名录目的两个工程（`pminv` 与 `aim` 都有 `hotspot` 目录）只有它能区分；
    /// 前端 `mergeStreamedItems` 的组匹配也从「按模块」改成「按根 + 模块」。
    pub root: String,
    /// 状态字母：M A D ? C ! R G。
    pub letter: String,
    pub status: String,
    pub revision: i64,
    pub is_dir: bool,
    /// 是否被忽略规则挡掉（构建产物、冲突残留）。
    ///
    /// 标记放在条目上而不是整份结果过滤掉：「显示全部」只是界面开关，
    /// 让后端按开关重扫一遍等于点一下按钮等 7.6 秒，而扫出来的东西完全一样。
    pub ignored: bool,
    /// 本地文件修改时间（毫秒 epoch），读不到为 `None`。
    ///
    /// 排序用：前端「按改动时间」不再重扫后端。取不到是常态（删除 `D`、
    /// 缺失 `!`、权限），所以是 `Option` 而不是 0——0 会被当成 1970 年排到最后。
    pub mtime_ms: Option<i64>,
}

/// 一个模块分组。
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeGroup {
    pub module: String,
    /// 该组所属工程的工作副本根（与组内条目一致）。
    pub root: String,
    pub items: Vec<ChangeItem>,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangesView {
    pub groups: Vec<ChangeGroup>,
    /// 过滤后剩下的条目数。
    pub shown: usize,
    /// 桥报上来的条目总数（含被过滤掉的）。
    pub total: usize,
    /// 被忽略规则挡掉的条数——界面用它说明「还有 N 条构建产物没显示」。
    pub ignored: usize,
}

/// SVN 状态名 → 单字母。未知状态一律给 `?`，不猜。
pub fn status_letter(status: &str) -> &'static str {
    match status {
        "modified" => "M",
        "added" => "A",
        "deleted" => "D",
        "replaced" => "R",
        "conflicted" => "C",
        "missing" => "!",
        "merged" => "G",
        "obstructed" => "~",
        "unversioned" => "?",
        _ => "?",
    }
}

/// 构建产物 / 冲突残留 / 自己的工作文件：默认不当作「改动」显示。
///
/// 判断只看**相对路径**，不看绝对路径——工作区根可能就叫 `classes`（不可能，但规则
/// 不该依赖根名）。目录按整段匹配（`classes/` 之下全部忽略），文件按后缀匹配。
pub fn is_ignored(rel: &str, is_dir: bool) -> bool {
    let rel = rel.replace('\\', "/");
    let segs: Vec<&str> = rel.split('/').filter(|s| !s.is_empty()).collect();
    if segs.is_empty() {
        return false;
    }
    // 目录名（任意层级）命中即忽略，其后代自然也忽略
    const IGNORED_DIRS: [&str; 6] = [
        "classes",
        "out",
        "target",
        ".nc-compile",
        ".ncforge-tmp",
        "bin",
    ];
    for (i, seg) in segs.iter().enumerate() {
        let is_last = i == segs.len() - 1;
        if (!is_last || is_dir) && IGNORED_DIRS.contains(&seg.to_ascii_lowercase().as_str()) {
            return true;
        }
    }
    let name = segs[segs.len() - 1];
    let lower = name.to_ascii_lowercase();
    // 冲突残留：Eclipse/SVN 的 .mine、.r1234
    if lower.ends_with(".mine") || is_rev_suffix(&lower) {
        return true;
    }
    if is_dir {
        return false;
    }
    const IGNORED_EXT: [&str; 6] = [".class", ".jar", ".zip", ".log", ".tmp", ".bak"];
    IGNORED_EXT.iter().any(|e| lower.ends_with(e))
}

/// `.r123` / `.r1234.2` 这类冲突副本后缀。
fn is_rev_suffix(lower: &str) -> bool {
    let mut rest = lower;
    // 允许尾部再挂序号（.r1234.2）
    if let Some(dot) = rest.rfind('.') {
        if rest[dot + 1..].chars().all(|c| c.is_ascii_digit()) && dot + 1 < rest.len() {
            rest = &rest[..dot];
        }
    }
    match rest.rfind(".r") {
        Some(i) => {
            let digits = &rest[i + 2..];
            !digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit())
        }
        None => false,
    }
}

/// 相对路径 → 模块名（第一段目录）。根下的文件归「根目录」。
pub fn module_of(rel: &str) -> String {
    let rel = rel.replace('\\', "/");
    let mut segs = rel.split('/').filter(|s| !s.is_empty());
    match (segs.next(), segs.next()) {
        (Some(first), Some(_)) => first.to_string(),
        _ => "根目录".to_string(),
    }
}

/// 相对路径（正斜杠）。不在根之下时原样返回。
pub fn relative(root: &Path, path: &Path) -> String {
    match path.strip_prefix(root) {
        Ok(p) => p.to_string_lossy().replace('\\', "/"),
        Err(_) => path.to_string_lossy().replace('\\', "/"),
    }
}

/// 本地修改时间（毫秒 epoch）。读不到一律 `None`，不让一次 stat 失败毁掉整份列表。
///
/// 只对**改动条目**取：桥是 `reportAll=false`，12757 个条目只回约 28 条，
/// 所以这点 IO 相对 7.6 秒的扫描可以忽略。
///
/// 语义要说清楚：这是「文件最后一次被写」的时间，对 M / A / ? 就是本次改动
/// （`svn update` 刷下来的文件状态是 normal，进不了这份列表）；被删除/缺失的
/// 文件拿不到，界面排到最后。
fn fs_modified_ms(path: &str) -> Option<i64> {
    let md = std::fs::metadata(path).ok()?;
    let m = md.modified().ok()?;
    m.duration_since(std::time::UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis() as i64)
}

/// 原始状态 → 界面条目（拼字段、打忽略标记）。**不分组**。
///
/// 分组排序在 [`build_changes`]；单独拆出来给流式上屏用：桥每扫完一个模块就推
/// 一次该模块的原始条目，后端转成界面条目立刻发给前端，不等整轮扫完。
pub fn items_for(root: &Path, raw: &[RawEntry]) -> Vec<ChangeItem> {
    let root_s = crate::nc_home::strip_verbatim(root).display().to_string();
    raw.iter()
        .map(|e| {
            let p = Path::new(&e.path);
            let rel = relative(root, p);
            ChangeItem {
                module: module_of(&rel),
                root: root_s.clone(),
                ignored: is_ignored(&rel, e.dir),
                path: e.path.clone(),
                letter: status_letter(&e.status).to_string(),
                status: e.status.clone(),
                revision: e.revision,
                is_dir: e.dir,
                mtime_ms: fs_modified_ms(&e.path),
                rel,
            }
        })
        .collect()
}

/// 原始状态 → 界面视图：按模块分组（模块按条目数降序，条目按路径升序）。
///
/// **不在这里按忽略规则删条目**：条目带上 `ignored` 标记，由界面决定显不显示。
/// 这样左栏那个「显示全部」开关是纯前端的，不会又触发一次全量 status。
pub fn build_changes(root: &Path, raw: &[RawEntry]) -> ChangesView {
    let mut items = items_for(root, raw);
    items.sort_by_key(|a| a.rel.to_lowercase());

    let mut groups: Vec<ChangeGroup> = Vec::new();
    for item in items {
        match groups.iter_mut().find(|g| g.module == item.module) {
            Some(g) => g.items.push(item),
            None => groups.push(ChangeGroup {
                module: item.module.clone(),
                root: item.root.clone(),
                items: vec![item],
            }),
        }
    }
    groups.sort_by(|a, b| {
        b.items
            .len()
            .cmp(&a.items.len())
            .then_with(|| a.module.cmp(&b.module))
    });
    counts(groups, raw.len())
}

/// 多工程视图（v2）：每个根各走一遍 [`build_changes`]，按 `roots` 的顺序拼接——
/// **工程Major**：先是一个工程的各组，再是下一个工程的。同名录目的两个工程
/// （`pminv` 与 `aim` 都有 `hotspot`）因此是两个独立的组，前端按 `root` 区分。
///
/// 计数是各根之和（`shown` / `total` / `ignored` 与单根版同一口径）。
pub fn build_changes_multi(per_root: &[(&Path, &[RawEntry])]) -> ChangesView {
    let mut groups: Vec<ChangeGroup> = Vec::new();
    let mut total = 0usize;
    for (root, raw) in per_root {
        total += raw.len();
        groups.extend(build_changes(root, raw).groups);
    }
    counts(groups, total)
}

/// 分组 → 视图（三个计数与 `build_changes` 同一口径：shown = total − ignored）。
fn counts(groups: Vec<ChangeGroup>, total: usize) -> ChangesView {
    let ignored: usize = groups
        .iter()
        .map(|g| g.items.iter().filter(|i| i.ignored).count())
        .sum();
    let shown: usize = groups.iter().map(|g| g.items.len()).sum::<usize>() - ignored;
    ChangesView {
        groups,
        shown,
        total,
        ignored,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn raw(path: &str, status: &str, dir: bool) -> RawEntry {
        RawEntry {
            path: path.to_string(),
            status: status.to_string(),
            revision: 1,
            dir,
        }
    }

    #[test]
    fn 状态名映射到字母() {
        assert_eq!(status_letter("modified"), "M");
        assert_eq!(status_letter("unversioned"), "?");
        assert_eq!(status_letter("conflicted"), "C");
        assert_eq!(status_letter("deleted"), "D");
        assert_eq!(status_letter("什么鬼"), "?");
    }

    #[test]
    fn 构建产物与冲突残留被忽略() {
        assert!(is_ignored("baseapp/classes/nc/ui/A.class", false));
        assert!(is_ignored("gsp/classes", true));
        assert!(is_ignored("newar/.nc-compile", true));
        assert!(is_ignored("pu/src/A.java.mine", false));
        assert!(is_ignored("pu/src/A.java.r14231", false));
        assert!(is_ignored("pu/src/A.java.r14231.2", false));
        assert!(is_ignored("pu/src/A.class", false));
        // 真改动不能误杀
        assert!(!is_ignored("pu/src/private/nc/impl/A.java", false));
        assert!(!is_ignored(".module_prj", false));
        // 名字里带 r 数字但不是冲突后缀
        assert!(!is_ignored("pu/src/Rule2.java", false));
        assert!(!is_ignored("pu/src/r1200/Rule.java", false));
        // classes 出现在文件名里不算目录
        assert!(!is_ignored("pu/src/ClassesHelper.java", false));
    }

    #[test]
    fn 模块取第一段目录_根下文件归根目录() {
        assert_eq!(module_of("pu/src/A.java"), "pu");
        assert_eq!(module_of(".module_prj"), "根目录");
        assert_eq!(module_of("ic/eye/A.java"), "ic");
    }

    #[test]
    fn 分组按条目数降序且构建产物只打标记不删除() {
        // 组件拼路径：Unix 上反斜杠不是分隔符，strip_prefix 对 Windows
        // 字面量直接失败，rel 退化成整条绝对路径、模块名全乱
        // （2026-10-28 macOS CI 实测）。
        let root = PathBuf::from("C:").join("ws");
        let raw = vec![
            raw(
                &root.join("pu").join("A.java").to_string_lossy(),
                "modified",
                false,
            ),
            raw(
                &root
                    .join("pu")
                    .join("classes")
                    .join("A.class")
                    .to_string_lossy(),
                "unversioned",
                false,
            ),
            raw(
                &root.join("ic").join("B.java").to_string_lossy(),
                "added",
                false,
            ),
            raw(
                &root.join("ic").join("C.java").to_string_lossy(),
                "modified",
                false,
            ),
            raw(
                &root.join(".module_prj").to_string_lossy(),
                "modified",
                false,
            ),
        ];
        let v = build_changes(&root, &raw);
        assert_eq!(v.total, 5);
        // 构建产物仍在分组里（界面按标记隐藏），但计数不含它
        assert_eq!(v.ignored, 1);
        assert_eq!(v.shown, 4);
        assert_eq!(v.groups[0].module, "ic");
        assert_eq!(v.groups[0].items.len(), 2);
        assert_eq!(v.groups[1].module, "pu");
        assert_eq!(v.groups[1].items.len(), 2);
        assert_eq!(v.groups[2].module, "根目录");
        let class_item = v.groups[1]
            .items
            .iter()
            .find(|i| i.rel.ends_with(".class"))
            .expect("构建产物应仍在列表里");
        assert!(class_item.ignored, "构建产物必须带 ignored 标记");
        assert!(!v.groups[1]
            .items
            .iter()
            .any(|i| i.rel.ends_with("A.java") && i.ignored));
    }

    #[test]
    fn 相对路径统一正斜杠() {
        // 组件拼路径：Unix 上 strip_prefix 对 Windows 字面量失败，
        // 拿到的是整条绝对路径（2026-10-28 macOS CI 实测）。
        let root = PathBuf::from("C:").join("ws");
        let p = root.join("pu").join("src").join("A.java");
        assert_eq!(relative(&root, &p), "pu/src/A.java");
    }

    #[test]
    fn 文件不存在时_mtime_是_none_而不是_0() {
        // 0 会被前端当成 1970 年排在最后，但「读不到」和「很旧」是两件事：
        // 删除/缺失的条目就该排最后，用一个不存在的值排序会把它排到最前面。
        let root = PathBuf::from("C:").join("ws");
        let raw = vec![raw(
            &root.join("pu").join("A.java").to_string_lossy(),
            "modified",
            false,
        )];
        let v = build_changes(&root, &raw);
        assert_eq!(v.groups[0].items[0].mtime_ms, None);
    }

    #[test]
    fn items_for_不分组但字段与忽略标记齐全() {
        // 流式上屏按模块收条目，走的是这个函数：少一个字段（mtime / ignored）
        // 前端首屏渲染就会静默错位，而最终结果走的 build_changes 仍然是对的，
        // 两条路必须同一套拼装逻辑
        let root = PathBuf::from("C:").join("ws");
        let raw = vec![
            raw(
                &root.join("pu").join("A.java").to_string_lossy(),
                "modified",
                false,
            ),
            raw(
                &root
                    .join("pu")
                    .join("classes")
                    .join("A.class")
                    .to_string_lossy(),
                "unversioned",
                false,
            ),
        ];
        let items = items_for(&root, &raw);
        assert_eq!(items.len(), 2, "不分组：原样返回，条目数不变");
        assert_eq!(items[0].rel, "pu/A.java");
        assert_eq!(items[0].module, "pu");
        assert_eq!(items[0].letter, "M");
        assert!(!items[0].ignored);
        assert!(items[1].ignored, "构建产物仍要带 ignored 标记");
        assert_eq!(items[1].letter, "?");
        // 与 build_changes 同源：同一条 raw 两条路给出的条目必须逐字段相等
        let grouped = build_changes(&root, &raw);
        let flat: Vec<&ChangeItem> = grouped.groups.iter().flat_map(|g| g.items.iter()).collect();
        assert_eq!(flat.len(), items.len());
        for (a, b) in flat.iter().zip(items.iter()) {
            assert_eq!(**a, *b, "两条路的条目必须一致");
        }
    }

    #[test]
    fn 序列化字段是_camel_case() {
        // 这三个 struct 没跟 `commands/svn_cmds.rs` 的 DTO 一样带 rename_all，
        // 实测会把 `is_dir` 原样吐给前端——而前端 TS 类型写的是 `isDir`，
        // 于是目录判断（CommitPanel 过滤、RightPane 提示、审查进度分母）全是 undefined。
        let item = ChangeItem {
            path: "a".into(),
            rel: "a".into(),
            module: "pu".into(),
            root: "C:/ws".into(),
            letter: "M".into(),
            status: "modified".into(),
            revision: 1,
            is_dir: false,
            ignored: false,
            mtime_ms: Some(1),
        };
        let json = serde_json::to_string(&item).expect("序列化");
        assert!(json.contains("\"isDir\""), "字段名应是 camelCase：{json}");
        assert!(json.contains("\"mtimeMs\""), "字段名应是 camelCase：{json}");
        assert!(
            json.contains("\"root\""),
            "多工程字段 root 必须下发：{json}"
        );
        assert!(!json.contains("\"is_dir\""), "不能出现 snake_case：{json}");
    }

    #[test]
    fn 多根视图_同名录目按根分开() {
        // pminv 与 aim 都有 hotspot 目录：模块名撞车时只有 root 能区分两个组
        let main = PathBuf::from("C:").join("nc");
        let aim = PathBuf::from("C:").join("aim");
        let raw_main = vec![raw(
            &main.join("hotspot").join("A.java").to_string_lossy(),
            "modified",
            false,
        )];
        let raw_aim = vec![raw(
            &aim.join("hotspot").join("B.java").to_string_lossy(),
            "added",
            false,
        )];
        let v = build_changes_multi(&[(&main, &raw_main), (&aim, &raw_aim)]);
        assert_eq!(v.groups.len(), 2, "同名录目必须是两个组");
        assert_eq!(v.groups[0].module, "hotspot");
        assert_eq!(
            v.groups[0].root,
            crate::nc_home::strip_verbatim(&main).display().to_string()
        );
        assert_eq!(
            v.groups[1].root,
            crate::nc_home::strip_verbatim(&aim).display().to_string()
        );
        assert_eq!(v.total, 2);
        assert_eq!(v.shown, 2);
        assert_eq!(v.ignored, 0);
        // 每个条目都带自己的根（流式合并按根+模块定位组）
        for g in &v.groups {
            for it in &g.items {
                assert_eq!(it.root, g.root);
            }
        }
    }

    #[test]
    fn 真实文件能取到_mtime() {
        let dir = std::env::temp_dir().join(format!("ncf-svn-view-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("建临时目录");
        let f = dir.join("A.java");
        std::fs::write(&f, b"x").expect("写临时文件");
        let root = PathBuf::from("C:").join("ws");
        let raw = vec![raw(&f.to_string_lossy(), "modified", false)];
        let v = build_changes(&root, &raw);
        let ms = v.groups[0].items[0].mtime_ms.expect("刚写的文件必须有时间");
        // 10 分钟内：防止多年以后时钟异常时这条测试变成莫名其妙的时间断言
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64;
        assert!(
            ms > now - 600_000 && ms <= now,
            "mtime 应在刚刚：{ms} vs {now}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
