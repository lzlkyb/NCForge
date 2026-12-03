//! 启动配置库的命令层：list / save / delete / duplicate。
//!
//! 与全局配置（`config.json`）刻意分开：那边是「这台机器上怎么用」，这边是
//! 「这个工作区有哪几种起法」。四个命令都是「读全量 → 改一条 → 写全量」，
//! 串行化闸门在 [`AppState::update_launch_configs`]（与 `config_write` 同型，
//! 理由见那边的注释）。
//!
//! 🔴 **存在工作区级，不是工程级**（2026-12-03 改）。见 [`store_root`]。
//!
//! 启动配置**不执行任何东西**：它只是把一次启动的要素存下来，真正去起进程的仍是
//! `server_start` / `client_start` / `java_run`（它们各自接收覆盖参数）。

use std::path::PathBuf;
use std::sync::Arc;

use serde::Serialize;
use tauri::State;

use crate::app_error::AppError;
use crate::launch_config::{self, LaunchConfig};
use crate::state::AppState;

/// 命令的返回体：全量配置 + 读取时攒下的说明。
///
/// 为什么连 save / delete 也返回全量：前端拿到即可刷新，省掉「改完再 list 一次」
/// 的那一趟 IPC；而那一路恰好最容易和并发的一次保存交叉，拿到旧列表。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchConfigList {
    pub configs: Vec<LaunchConfig>,
    /// 读取时跳过/降级的条目说明（文件损坏、重名、校验不过）。正常为空。
    pub notes: Vec<String>,
    /// `save` / `duplicate` 入库后的那条配置 id；`list` / `delete` 恒为 null。
    ///
    /// 前端「保存后顺手选中新建的这条」本该靠前后列表做差集，但差集在缓存
    /// 还没预热时（`before` 为空集）恒真，会选中列表里第一条旧配置；duplicate
    /// 又会换 id，也得多写一层特判。由后端直接给出答案最省事也最不会错。
    pub saved_id: Option<String>,
    /// 这份列表是**哪个工作区**的。`null` = 还没有工作区。
    ///
    /// 前端核对它：读 A 却拿到 B 的清单（缓存键错、参数在半路丢了）时，界面会把
    /// 别处的配置显示成这里的，用户照着它起进程、参数完全是另一套。
    pub workspace: Option<String>,
}

/// 启动配置库的**存放目录**：工作区目录，不是某个工程。
///
/// Eclipse 把 `.launch` 存在 `<workspace>/.metadata/.plugins/org.eclipse.debug.core/`，
/// 一条配置能指任意工程（`.launch` 里的 `PROJECT_ATTR` 就是证据）。我们原来按工程存
/// （`<工程>/.ncforge/launches.json`，v2 F16），做那个决定时配置里还没有「工程」这个
/// 概念；加了 `projectRoot` 之后它就自相矛盾了——「EyePortal 的配置说启动 pm」，而读
/// 它的两条路（抽屉读焦点工程、开始开发读会话根）必然分叉：焦点在 EyePortal 上选了
/// 这条配置，点开始开发读到的是 newar 那份，解析不到 ⇒ **静默回落成 newar**。
/// 改存工作区级后只有一份，两条路读同一份，分叉从结构上消失。
///
/// `Ok(None)` = 还没有工作区：list 回空列表，写操作由调用方报错。
async fn store_root(st: &Arc<AppState>) -> Result<Option<PathBuf>, AppError> {
    let (primary, configured) = {
        let cfg = st.config.read().await;
        (cfg.workspace_root.clone(), cfg.workspace_dir.clone())
    };
    let Some(primary) = primary
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
    else {
        return Ok(None);
    };
    // 与 bmf / lang / svn / 白名单同一口径：配置里记了的用它，否则取工程根的父目录。
    Ok(crate::workspace_projects::workspace_dir_of(
        std::path::Path::new(&primary),
        configured.as_deref(),
    ))
}

/// 定位配置库 + 做一次性迁移。返回（工作区目录, 迁移说明）。
///
/// 读操作也会触发迁移：否则升级后打开界面是空列表，用户以为配置全丢了，
/// 直到他保存一次才「自己冒出来」。迁移本身在 `AppState::migrate_launch_configs`
/// 的写锁内做（并发安全的理由见那边）。
async fn ensure_store(st: &Arc<AppState>) -> Result<Option<(PathBuf, Vec<String>)>, AppError> {
    let Some(ws) = store_root(st).await? else {
        return Ok(None);
    };
    // 常见路径（配置库已在）：一次 is_file 就够，不去 clone 工程清单
    if launch_config::config_path(&ws).is_file() {
        return Ok(Some((ws, Vec::new())));
    }
    let sources: Vec<(String, PathBuf)> = st
        .config
        .read()
        .await
        .project_members
        .clone()
        .unwrap_or_default()
        .into_iter()
        .map(|m| (m.name, PathBuf::from(m.path)))
        .collect();
    let notes = st.migrate_launch_configs(ws.clone(), sources).await;
    Ok(Some((ws, notes)))
}

/// 定位 + 迁移 + 读出来。
async fn open_store(
    st: &Arc<AppState>,
) -> Result<Option<(launch_config::LaunchConfigFile, Vec<String>, PathBuf)>, AppError> {
    let Some((ws, mut notes)) = ensure_store(st).await? else {
        return Ok(None);
    };
    let (file, read_notes) = st
        .launch_configs_at_path(ws.clone())
        .await
        .map_err(|e| AppError::internal("launch.readFailed", format!("读取任务异常退出：{e}")))?;
    notes.extend(read_notes);
    Ok(Some((file, notes, ws)))
}

/// 列出工作区的启动配置。没有选工作区时返回空列表（不是错误）——
/// 面板在没选工程时本来就不展示启动按钮，不该弹一次错。
#[tauri::command]
pub async fn launch_config_list(
    state: State<'_, Arc<AppState>>,
) -> Result<LaunchConfigList, AppError> {
    let st = state.inner().clone();
    let Some((file, notes, ws)) = open_store(&st).await? else {
        return Ok(LaunchConfigList {
            configs: Vec::new(),
            notes: Vec::new(),
            saved_id: None,
            workspace: None,
        });
    };
    Ok(LaunchConfigList {
        configs: file.configs,
        notes,
        saved_id: None,
        workspace: Some(ws.to_string_lossy().into_owned()),
    })
}

/// 新增或更新一条（`id` 为空串 = 新建）。返回入库后的全量列表与这条的 id。
#[tauri::command]
pub async fn launch_config_save(
    state: State<'_, Arc<AppState>>,
    config: LaunchConfig,
) -> Result<LaunchConfigList, AppError> {
    let st = state.inner().clone();
    let (ws, mut notes) = ensure_store(&st)
        .await?
        .ok_or_else(|| AppError::input("launch.noWorkspace", "尚未选择工作区目录"))?;
    let echo = ws.to_string_lossy().into_owned();
    let (file, read_notes, saved) = st
        .update_launch_configs(ws, |f| launch_config::upsert(f, config.clone()))
        .await
        .map_err(classify_edit_error)?;
    notes.extend(read_notes);
    Ok(LaunchConfigList {
        configs: file.configs,
        notes,
        saved_id: Some(saved.id),
        workspace: Some(echo),
    })
}

/// 删除一条。
#[tauri::command]
pub async fn launch_config_delete(
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<LaunchConfigList, AppError> {
    let st = state.inner().clone();
    let (ws, mut notes) = ensure_store(&st)
        .await?
        .ok_or_else(|| AppError::input("launch.noWorkspace", "尚未选择工作区目录"))?;
    let echo = ws.to_string_lossy().into_owned();
    let (file, read_notes, ()) = st
        .update_launch_configs(ws, |f| launch_config::remove(f, &id))
        .await
        .map_err(classify_edit_error)?;
    notes.extend(read_notes);
    Ok(LaunchConfigList {
        configs: file.configs,
        notes,
        saved_id: None,
        workspace: Some(echo),
    })
}

/// 复制一条（名字加「副本」后缀，插在原件后面）。
#[tauri::command]
pub async fn launch_config_duplicate(
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<LaunchConfigList, AppError> {
    let st = state.inner().clone();
    let (ws, mut notes) = ensure_store(&st)
        .await?
        .ok_or_else(|| AppError::input("launch.noWorkspace", "尚未选择工作区目录"))?;
    let echo = ws.to_string_lossy().into_owned();
    let (file, read_notes, created) = st
        .update_launch_configs(ws, |f| launch_config::duplicate(f, &id))
        .await
        .map_err(classify_edit_error)?;
    notes.extend(read_notes);
    Ok(LaunchConfigList {
        configs: file.configs,
        notes,
        saved_id: Some(created.id),
        workspace: Some(echo),
    })
}

/// 供 `server_start` / `server_command_line` 校验启动配置带来的覆盖值。
///
/// 单独抽出来是因为两处都要校验，而规则必须与配置库里那份一致：
/// 界面手填和选配置是同一条路，不该有两套边界。
pub(crate) fn check_middleware_overrides(
    heap_mb: Option<u32>,
    hotwebs: Option<&[String]>,
    vm_extra: Option<&[String]>,
) -> Result<(), AppError> {
    crate::launch::validate_heap_mb(heap_mb).map_err(|e| AppError::input("launch.badHeap", e))?;
    launch_config::validate_hotwebs(hotwebs)
        .map_err(|e| AppError::input("launch.badHotwebs", e))?;
    if let Some(list) = vm_extra {
        // 启动前的第二道门：手改过的 launches.json 会绕过 upsert 的校验，
        // 而这条参数会原样进命令行，不能只靠保存时那一次
        launch_config::validate_vm_extra(list)
            .map_err(|e| AppError::input("launch.badVmArgs", e))?;
    }
    Ok(())
}

/// 供 `client_start` / `client_command_line` 校验堆上限覆盖值。
pub(crate) fn check_client_overrides(heap_mb: Option<u32>) -> Result<(), AppError> {
    crate::launch::validate_heap_mb(heap_mb).map_err(|e| AppError::input("launch.badHeap", e))
}

/// 把 save / delete / duplicate 的错误归类：找不到是数据问题，其余照旧。
///
/// 不为每个失败点发明 code：前端只对 `launch.notFound` 做特殊呈现（「配置已被
/// 别人删了」），其余统一走 detail——重名、越界这些 detail 本身就是可执行的建议。
pub(crate) fn classify_edit_error(e: String) -> AppError {
    if e.contains("不存在") || e.contains("已被删除") {
        AppError::data("launch.notFound", e)
    } else {
        AppError::data("launch.saveFailed", e)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 覆盖参数复用同一套校验() {
        assert!(check_middleware_overrides(Some(4096), None, None).is_ok());
        assert!(check_middleware_overrides(Some(70000), None, None).is_err());
        assert!(check_middleware_overrides(None, Some(&["a,b".to_string()]), None).is_err());
        // -D 走同一条门：手改过的 launches.json 会绕过保存时校验，启动前必须再判一次
        assert!(check_middleware_overrides(
            None,
            None,
            Some(&["-Dnc.exclude.modules=testbill".into()])
        )
        .is_ok());
        let bad = check_middleware_overrides(None, None, Some(&["-Xmx8g".into()])).unwrap_err();
        assert_eq!(bad.code, "launch.badVmArgs");
        assert!(check_client_overrides(Some(768)).is_ok());
        assert!(check_client_overrides(Some(1)).is_err());
    }

    #[test]
    fn 删除类错误归类为找不到() {
        let e = classify_edit_error("配置不存在或已被删除".into());
        assert_eq!(e.code, "launch.notFound");
        let e = classify_edit_error("已存在同名配置".into());
        assert_eq!(e.code, "launch.saveFailed");
    }

    #[test]
    fn 空列表序列化成前端形状() {
        let list = LaunchConfigList {
            configs: Vec::new(),
            notes: vec!["坏了".into()],
            saved_id: None,
            workspace: Some("C:\\ws".into()),
        };
        let json = serde_json::to_value(&list).unwrap();
        assert_eq!(json["configs"].as_array().unwrap().len(), 0);
        assert_eq!(json["notes"][0], "坏了");
        //  camelCase 是 IPC 契约；savedId / workspace 恒在（null 也算），前端不用判字段有无
        assert!(json.get("configs").is_some() && json.get("notes").is_some());
        assert!(json["savedId"].is_null());
        assert_eq!(json["workspace"], "C:\\ws");
        // 没有工作区时 workspace 显式是 null，不是缺字段
        let empty = LaunchConfigList {
            configs: Vec::new(),
            notes: Vec::new(),
            saved_id: None,
            workspace: None,
        };
        assert!(serde_json::to_value(&empty).unwrap()["workspace"].is_null());
    }

    fn member(name: &str, dir: &std::path::Path) -> (String, std::path::PathBuf) {
        (name.into(), dir.to_path_buf())
    }

    fn migrate(
        ws: &std::path::Path,
        sources: &[(String, std::path::PathBuf)],
    ) -> Result<Option<(usize, Vec<String>)>, String> {
        crate::launch_migrate::migrate_from_projects(ws, sources)
    }

    fn write_config(dir: &std::path::Path, name: &str, id: &str) {
        let mut file = crate::launch_config::LaunchConfigFile::new();
        file.configs.push(crate::launch_config::LaunchConfig {
            id: id.into(),
            name: name.into(),
            target: crate::launch_config::LaunchTarget::Middleware(Default::default()),
        });
        crate::launch_config::save(dir, &file).unwrap();
    }

    #[test]
    fn 工程级旧配置一次性并进工作区级() {
        let ws = crate::test_support::tmp("lc-migrate");
        let a = ws.join("newar");
        let b = ws.join("pm");
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        // 两个工程各有一条同名配置：旧的按工程存，所以这种重名是常态
        write_config(&a, "日常", "lc-a");
        write_config(&b, "日常", "lc-b");
        let (count, _notes) = migrate(&ws, &[member("newar", &a), member("pm", &b)])
            .unwrap()
            .unwrap();
        assert_eq!(count, 2);
        let merged = crate::launch_config::load(&ws);
        assert_eq!(merged.configs.len(), 2);
        // 重名的加工程前缀，不是互相顶掉一条
        assert!(merged.configs.iter().any(|c| c.name == "newar · 日常"));
        assert!(merged.configs.iter().any(|c| c.name == "pm · 日常"));
        assert!(crate::launch_config::config_path(&ws).is_file());
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn 单个工程的旧配置迁移时保持原名() {
        let ws = crate::test_support::tmp("lc-migrate-one");
        let a = ws.join("newar");
        std::fs::create_dir_all(&a).unwrap();
        write_config(&a, "日常", "lc-a");
        let (count, _notes) = migrate(&ws, &[member("newar", &a)]).unwrap().unwrap();
        assert_eq!(count, 1);
        // 只有一个来源时加前缀只是噪音：用户原来叫「日常」，迁完还该叫「日常」
        assert_eq!(crate::launch_config::load(&ws).configs[0].name, "日常");
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn 工作区级已存在时不再迁移_否则删掉的配置会复活() {
        let ws = crate::test_support::tmp("lc-migrate-once");
        let a = ws.join("newar");
        std::fs::create_dir_all(&a).unwrap();
        write_config(&a, "日常", "lc-a");
        // 工作区级已经有文件（内容是空，模拟用户把配置全删了）
        crate::launch_config::save(&ws, &crate::launch_config::LaunchConfigFile::new()).unwrap();
        assert!(migrate(&ws, &[member("newar", &a)]).unwrap().is_none());
        assert_eq!(crate::launch_config::load(&ws).configs.len(), 0);
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn 一份旧配置都没有时不创建空文件() {
        let ws = crate::test_support::tmp("lc-migrate-none");
        assert!(migrate(&ws, &[]).unwrap().is_none());
        assert!(!crate::launch_config::config_path(&ws).exists());
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn 一条配置序列化时带kind标签() {
        let file = crate::launch_config::LaunchConfigFile::new();
        assert!(file.configs.is_empty());
        let json = serde_json::to_value(LaunchConfig {
            id: "lc-1".into(),
            name: "日常".into(),
            target: crate::launch_config::LaunchTarget::Middleware(Default::default()),
        })
        .unwrap();
        assert_eq!(json["target"]["kind"], "middleware");
        assert_eq!(json["name"], "日常");
    }
}
