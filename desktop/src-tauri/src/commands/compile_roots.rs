//! 多工程归属（v2，2026-11-24 拍板：「打开谁编译谁」）的路径解析。
//!
//! 从 `compile_cmds` 拆出（体量门禁：单文件 ≤600 行）。放这里是因为它不依赖
//! ecj / 类索引 / 进度投送那些编排逻辑，只做「路径 → (归属工程根, 模块)」的
//! 纯解析，可以独立单测。对外路径保持不变：`super::compile_cmds::ProjectRoots`
//! 等符号由 `compile_cmds` 重导出，调用方无需改动。

use std::path::{Path, PathBuf};

use crate::compile;
use crate::security::path::{display_path, resolve_safe_path_async};
use crate::state::AppState;

/// `module_of` 的「真模块」版：工程根下**散放的文件**不算模块。
///
/// `module_of` 是纯词法的：`<root>/loose.java` 会算出 `Some("loose.java")`——
/// 与 `<root>/hotspot/A.java` 的 `Some("hotspot")` 同形，只有落一次盘分得清
/// （2026-11-25 B7 实测补上：`resolve_module_opt` / `resolve_in_roots` 文档里
/// 「散放文件 → 不在模块里」的承诺原先从没兑现，保存这种文件会拿一个不存在的
/// 模块目录去编、打开它会拿它去建 jdt.ls 影子工程）。
///
/// 快路径不碰盘：模块内的文件第一级目录与文件名不同，直接采用；只有
/// 「文件名 == 模块名」的歧义形态（模块目录本身 / 散放文件）才 `is_file`
/// 甄别，且 metadata 是同步 IO，走 `spawn_blocking`（审查报告 D2）。
pub(super) async fn module_of_dir(root: &Path, target: &Path) -> Option<String> {
    let module = compile::module_of(root, target)?;
    let ambiguous = target
        .file_name()
        .is_some_and(|n| n.to_string_lossy().eq_ignore_ascii_case(&module));
    if !ambiguous {
        return Some(module);
    }
    let for_stat = target.to_path_buf();
    let is_file = tauri::async_runtime::spawn_blocking(move || for_stat.is_file())
        .await
        .unwrap_or(false);
    (!is_file).then_some(module)
}

/// 一个路径解析出来的归属：工程根（两态）+ 模块名 + 规整后的目标路径。
pub(super) struct ResolvedModule {
    /// 在 `ProjectRoots` 里的下标。
    pub root_idx: usize,
    /// canonicalize + 去 `\\?\`（`module_of` / 前缀匹配用）。
    pub root: PathBuf,
    pub module: String,
    pub target: PathBuf,
}

/// 全部导入工程的根（v2，2026-11-24 拍板：「打开谁编译谁」）。
///
/// 与 `compile_cmds::workspace_roots`（会话根单根）的分工：编译要把文件归属到
/// **它自己**的工程根上。按会话根解析的话，`newar` 的同级工程 EyePortal 里的文件会被
/// `resolve_safe_path` 直接拒掉（白名单里没有它）——而 v2 之后它和工作区里的工程一样能编。
///
/// 口径与 `workspace_allowlist::allowed_roots_from` 同一份（`merge`：`.classpath` 闭包 +
/// 用户导入清单 + 主工程兜底；不套 working set）。canonicalize 之后与
/// `resolve_safe_path` 的返回值同空间，最长匹配才判得准——`main/pminv` 这种嵌套工程
/// （既是 main 的子目录、又是独立工程）必须归到更具体的根，按短根算会把文件编进
/// 另一个工程的产物目录。
pub(super) struct ProjectRoots {
    /// 配置原值：`resolve_safe_path` 的白名单入参。
    raws: Vec<String>,
    /// canonicalize + 去 `\\?\`：前缀匹配与 `module_of` 用。
    canons: Vec<PathBuf>,
}

impl ProjectRoots {
    /// 读配置 + 在阻塞线程里 canonicalize 各根（命令入口用）。
    pub(super) async fn load(state: &AppState) -> Result<Self, String> {
        let cfg = state.config.read().await.clone();
        tauri::async_runtime::spawn_blocking(move || Self::from_cfg(&cfg))
            .await
            .map_err(|e| format!("后台任务失败: {e}"))?
            .ok_or_else(|| "尚未选择工作区目录".to_string())
    }

    /// 同步核心（吃 `cfg`）：单测与「已在阻塞线程里」的调用方用。
    pub(super) fn from_cfg(cfg: &crate::config::AppConfig) -> Option<Self> {
        let raws = super::workspace_allowlist::allowed_roots_from(cfg);
        if raws.is_empty() {
            return None;
        }
        let canons = raws
            .iter()
            .map(|r| {
                std::fs::canonicalize(r)
                    .map(|p| PathBuf::from(display_path(&p)))
                    .unwrap_or_else(|_| PathBuf::from(r))
            })
            .collect();
        Some(Self { raws, canons })
    }

    /// 路径归属的工程根下标：**最长匹配**（`target` 与各根都已 canonicalize）。
    pub(super) fn owning(&self, target: &Path) -> Option<usize> {
        self.canons
            .iter()
            .enumerate()
            .filter(|(_, r)| target.starts_with(r))
            .max_by_key(|(_, r)| r.as_os_str().len())
            .map(|(i, _)| i)
    }

    /// 显式入参的根：必须在导入清单里（大小写 / 分隔符不敏感）。
    ///
    /// 容忍尾斜杠：前端把「目录」原样传来时 `C:\ws\newar\` 与清单里的
    /// `C:\ws\newar` 是同一个工程，不剥掉尾分隔符就会被判成「不在导入清单里」。
    pub(super) fn index_of(&self, root: &str) -> Result<usize, String> {
        let norm = |s: &str| {
            s.replace('\\', "/")
                .trim_end_matches('/')
                .to_ascii_lowercase()
        };
        let want = norm(root);
        self.raws
            .iter()
            .position(|r| norm(r) == want)
            .ok_or_else(|| format!("目标工程不在导入清单里：{root}"))
    }

    /// 全部导入工程的配置原值（`resolve_safe_path` 白名单入参）。
    ///
    /// `pub(super)`：`java_run` 的运行目标可以位于**任一**导入工程（v2 F17），
    /// 白名单就是这份清单本身，不必再拼「会话根 + NC home」。
    pub(super) fn raws(&self) -> &[String] {
        &self.raws
    }

    /// 配置原值（`resolve_safe_path` 白名单用）。`pub(super)`：`compile_cmds` 的
    /// 显式根解析要按同一份清单 canonicalize。
    pub(super) fn raw(&self, idx: usize) -> &str {
        &self.raws[idx]
    }

    /// canonicalize + 去 `\\?\` 的根。`pub(super)`：编译要为每个归属根建一个 Ctx。
    pub(super) fn canon(&self, idx: usize) -> &Path {
        &self.canons[idx]
    }
}

/// 多根版路径解析：白名单放全部导入工程（一次 canonicalize 目标路径），归属根取
/// **最长匹配**，再按那个根算模块——`module_of` 按目标 root 算，天然隔离：
/// 两个工程的同名录目（pminv/aim/bill 都有 hotspot）不会并成一个模块。
///
/// 返回 `Ok(None)` = 在某个工程里、但不在任何模块目录下（工程根下散放的 `.java`）。
/// 路径不在任何已导入工程里 → `Err`（与旧版「不在工作区」同性质，只是网更宽）。
pub(super) async fn resolve_in_roots(
    roots: &ProjectRoots,
    path: &str,
) -> Result<Option<ResolvedModule>, String> {
    let resolved =
        resolve_safe_path_async(path.to_string(), roots.raws.clone(), Vec::new(), true).await?;
    let target = PathBuf::from(display_path(&resolved));
    let Some(idx) = roots.owning(&target) else {
        return Err("路径不在任何已导入的工程里".to_string());
    };
    Ok(module_of_dir(roots.canon(idx), &target)
        .await
        .map(|module| ResolvedModule {
            root_idx: idx,
            root: roots.canon(idx).to_path_buf(),
            module,
            target,
        }))
}

/// 显式目标根版解析：前端「编译这个工程」传入根时走这里。路径必须落在那个根下面
/// （`resolve_safe_path` 的白名单只放它一个），模块按它算。
pub(super) async fn resolve_in_root_at(
    roots: &ProjectRoots,
    idx: usize,
    path: &str,
) -> Result<ResolvedModule, String> {
    let resolved = resolve_safe_path_async(
        path.to_string(),
        vec![roots.raw(idx).to_string()],
        Vec::new(),
        true,
    )
    .await?;
    let target = PathBuf::from(display_path(&resolved));
    let module = module_of_dir(roots.canon(idx), &target)
        .await
        .ok_or_else(|| {
            "所选路径不在该工程的某个模块里（工程根应是 newar 这类包含各模块的目录）".to_string()
        })?;
    Ok(ResolvedModule {
        root_idx: idx,
        root: roots.canon(idx).to_path_buf(),
        module,
        target,
    })
}

/// v2 多工程归属（B7）：「打开谁编译谁」的路径解析。
#[cfg(test)]
mod project_roots_tests {
    use super::*;
    use crate::config::AppConfig;

    /// 主工程 + 两个导入成员（其中一个是主工程的**嵌套子目录**——pminv 形态）。
    ///
    /// `tmp()` 回的是 Windows verbatim 路径（`\\?\D:\…`），而产品链路
    /// （`resolve_safe_path` / `display_path` / `strip_verbatim`）全都剥掉前缀——
    /// 不剥的话 `owning` 的 `starts_with` 两边空间不同，全部失配。
    fn cfg_with_members(tag: &str, extra: &[&str], nested: Option<&str>) -> (AppConfig, PathBuf) {
        let temp = PathBuf::from(display_path(&crate::test_support::tmp(tag)));
        let primary = temp.join("main");
        std::fs::create_dir_all(&primary).unwrap();
        let mut members = Vec::new();
        for name in extra {
            let dir = temp.join(name);
            std::fs::create_dir_all(&dir).unwrap();
            members.push(crate::config::ProjectMemberConfig {
                name: (*name).to_string(),
                path: dir.display().to_string(),
            });
        }
        if let Some(inner) = nested {
            let dir = primary.join(inner);
            std::fs::create_dir_all(&dir).unwrap();
            members.push(crate::config::ProjectMemberConfig {
                name: inner.to_string(),
                path: dir.display().to_string(),
            });
        }
        let cfg = AppConfig {
            workspace_root: Some(primary.display().to_string()),
            project_members: Some(members),
            ..AppConfig::default()
        };
        (cfg, temp)
    }

    #[test]
    fn 归属取最长匹配的根_嵌套工程不归到父工程() {
        let (cfg, temp) = cfg_with_members("own-longest", &["linked"], Some("pminv"));
        let roots = ProjectRoots::from_cfg(&cfg).expect("有工作区就该有根");
        // main/pminv 既是 main 的子目录、又是独立工程：文件归 pminv（下标 2）
        let at = roots.owning(&temp.join("main").join("pminv").join("pu").join("A.java"));
        assert_eq!(at, Some(2), "嵌套工程必须归到更具体的根");
        // main 自己的文件仍归 main
        let own = roots.owning(&temp.join("main").join("gl").join("A.java"));
        assert_eq!(own, Some(0));
        // 平级导入成员
        let linked = roots.owning(&temp.join("linked").join("hotspot").join("B.java"));
        assert_eq!(linked, Some(1));
        // 清单之外：拒
        assert_eq!(roots.owning(&temp.join("outsider").join("C.java")), None);
        std::fs::remove_dir_all(&temp).ok();
    }

    #[test]
    fn 显式根必须在导入清单里_大小写不敏感() {
        let (cfg, temp) = cfg_with_members("own-explicit", &["linked"], None);
        let roots = ProjectRoots::from_cfg(&cfg).expect("有工作区就该有根");
        assert!(roots
            .index_of(&temp.join("linked").display().to_string())
            .is_ok());
        // 大小写 / 分隔符不一致也认（Windows 路径）
        let mixed = temp.join("linked").display().to_string().replace('\\', "/");
        assert!(roots.index_of(&mixed.to_uppercase()).is_ok());
        // 尾斜杠：前端把「目录」原样传来时的常见形态，不能让它在白名单外
        assert!(roots
            .index_of(&format!("{}\\", temp.join("linked").display()))
            .is_ok());
        assert!(roots
            .index_of(&format!(
                "{}/",
                temp.join("linked").display().to_string().replace('\\', "/")
            ))
            .is_ok());
        // 目录在盘上但没导入：拒
        let outsider = temp.join("outsider");
        std::fs::create_dir_all(&outsider).unwrap();
        assert!(roots.index_of(&outsider.display().to_string()).is_err());
        std::fs::remove_dir_all(&temp).ok();
    }

    #[tokio::test]
    async fn 解析到归属工程根并按那个根算模块() {
        let (cfg, temp) = cfg_with_members("own-resolve", &["linked"], Some("pminv"));
        let roots = ProjectRoots::from_cfg(&cfg).expect("有工作区就该有根");
        // pminv 里的文件：模块按 pminv 根算（不是 main 下的 "pminv"）
        let nested_file = temp.join("main").join("pminv").join("pu").join("A.java");
        std::fs::create_dir_all(nested_file.parent().unwrap()).unwrap();
        std::fs::write(&nested_file, "class A {}").unwrap();
        let r = resolve_in_roots(&roots, &nested_file.display().to_string())
            .await
            .expect("解析不该失败")
            .expect("在某个工程里");
        assert_eq!(r.module, "pu", "模块 = 归属根下的第一级目录");
        assert_eq!(r.root, temp.join("main").join("pminv"));
        // 平级成员的 hotspot：模块名与主工程可能的同名录目互不干扰
        let linked_file = temp.join("linked").join("hotspot").join("B.java");
        std::fs::create_dir_all(linked_file.parent().unwrap()).unwrap();
        std::fs::write(&linked_file, "class B {}").unwrap();
        let r2 = resolve_in_roots(&roots, &linked_file.display().to_string())
            .await
            .expect("解析不该失败")
            .expect("在某个工程里");
        assert_eq!(r2.module, "hotspot");
        assert_eq!(r2.root, temp.join("linked"));
        // 工程根下散放的文件（不在任何模块目录里）：Ok(None)，调用方静默跳过
        let loose = temp.join("linked").join("loose.java");
        std::fs::write(&loose, "class L {}").unwrap();
        assert!(resolve_in_roots(&roots, &loose.display().to_string())
            .await
            .expect("在工程里")
            .is_none());
        // 任何工程之外：Err
        let outsider = temp.join("outsider");
        std::fs::create_dir_all(&outsider).unwrap();
        assert!(
            resolve_in_roots(&roots, &outsider.join("X.java").display().to_string())
                .await
                .is_err()
        );
        std::fs::remove_dir_all(&temp).ok();
    }
}
