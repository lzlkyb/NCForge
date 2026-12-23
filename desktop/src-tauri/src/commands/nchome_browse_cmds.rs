//! Resource explorer commands. A caller can only echo the current workspace and NC home.

use crate::app_error::AppError;
use crate::nc_home;
use crate::nchome_browse::{self as browse, NcHomeEntry};
use crate::state::AppState;
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[derive(PartialEq, Eq)]
struct BrowseConfig {
    workspace_root: Option<String>,
    nc_home: Option<String>,
}

impl BrowseConfig {
    async fn current(state: &AppState) -> Self {
        let config = state.config.read().await;
        Self {
            workspace_root: config.workspace_root.clone(),
            nc_home: config.nc_home.clone(),
        }
    }

    fn root(&self, source: Option<&str>) -> Result<PathBuf, AppError> {
        let configured = self
            .nc_home
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let path = Path::new(configured.unwrap_or(nc_home::DEFAULT_NC_HOME));
        let root = browse::root(path).map_err(|e| {
            AppError::env("nchome.root", e).with_hint("请到 NC 环境设置检查安装目录")
        })?;
        if source.is_some() && nc_home::strip_verbatim(&root).to_str() != source {
            return Err(scope_changed());
        }
        if configured.is_none() && !nc_home::looks_like_nc_home(&root) {
            return Err(AppError::env("nchome.root", "请先在 NC 环境中配置安装目录"));
        }
        Ok(root)
    }
}

fn scope_changed() -> AppError {
    AppError::input(
        "nchome.scopeChanged",
        "当前工程或 NC 安装目录已变化，请重新展开 NCHOME",
    )
}

async fn with_home<T: Send + 'static>(
    state: &AppState,
    workspace_root: String,
    source: Option<String>,
    action: impl FnOnce(&Path) -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    let before = BrowseConfig::current(state).await;
    if before.workspace_root.as_deref() != Some(workspace_root.as_str()) {
        return Err(scope_changed());
    }
    let result = tauri::async_runtime::spawn_blocking(move || {
        let root = before.root(source.as_deref())?;
        let value = action(&root)?;
        Ok::<_, AppError>((before, value))
    })
    .await
    .map_err(|e| AppError::internal("nchome.task", e.to_string()))??;
    if result.0 != BrowseConfig::current(state).await {
        return Err(scope_changed());
    }
    Ok(result.1)
}

#[derive(serde::Serialize)]
pub struct NcHomeDirectory {
    source: String,
    entries: Vec<NcHomeEntry>,
}

#[tauri::command]
pub async fn nchome_list_dir(
    state: tauri::State<'_, Arc<AppState>>,
    workspace_root: String,
    source: Option<String>,
    directory: String,
) -> Result<NcHomeDirectory, AppError> {
    // Initial discovery may ask only for the current root. A child must echo that root.
    if source.is_none() && !directory.is_empty() {
        return Err(scope_changed());
    }
    with_home(state.inner(), workspace_root, source, move |root| {
        let entries =
            browse::list(root, &directory).map_err(|e| AppError::env("nchome.list", e))?;
        Ok(NcHomeDirectory {
            source: nc_home::strip_verbatim(root).to_string_lossy().into_owned(),
            entries,
        })
    })
    .await
}

#[derive(serde::Serialize)]
pub struct NcHomeText {
    text: String,
    decompiled: bool,
}

fn decode_file(root: &Path, entry: &str, config_dir: &Path) -> Result<NcHomeText, String> {
    let bytes = browse::read_file(root, entry)?;
    if entry.ends_with(".class") {
        let java = nc_home::find_java(root).ok_or("NC 安装目录中找不到 Java")?;
        let cfr = super::decompile_cmds::find_cfr(config_dir)?;
        // CFR opens the path again. Give it the bytes we already validated so a replaced entry
        // cannot direct the subprocess to a link or a different file.
        let snapshot = tempfile::Builder::new()
            .prefix("ncf-nchome-")
            .tempdir()
            .map_err(|e| e.to_string())?;
        let name = entry.rsplit('/').next().ok_or("无效的类文件名")?;
        let class = snapshot.path().join(name);
        std::fs::write(&class, bytes).map_err(|e| e.to_string())?;
        return Ok(NcHomeText {
            text: crate::decompile::run_cfr(&java, &cfr, &class, "")?,
            decompiled: true,
        });
    }
    let is_log = Path::new(entry)
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("log"));
    if !(is_log || crate::library_index::text_entry(entry))
        || (bytes.contains(&0) && crate::workspace::utf16_encoding(&bytes).is_none())
    {
        return Err("此 NCHOME 文件不支持文本预览".into());
    }
    Ok(NcHomeText {
        text: crate::workspace::decode_lossy(&bytes),
        decompiled: false,
    })
}

#[tauri::command]
pub async fn nchome_read_file(
    state: tauri::State<'_, Arc<AppState>>,
    workspace_root: String,
    source: String,
    entry: String,
) -> Result<NcHomeText, AppError> {
    let config_dir = state.config_dir.clone();
    with_home(state.inner(), workspace_root, Some(source), move |root| {
        decode_file(root, &entry, &config_dir).map_err(|e| AppError::env("nchome.read", e))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn configured_home_is_the_only_accepted_source() {
        let workspace = tempfile::tempdir().unwrap();
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let canonical = |p: &Path| {
            nc_home::strip_verbatim(&p.canonicalize().unwrap())
                .to_string_lossy()
                .into_owned()
        };
        let a_source = canonical(a.path());
        let b_source = canonical(b.path());
        let scope = BrowseConfig {
            workspace_root: Some(canonical(workspace.path())),
            nc_home: Some(a_source.clone()),
        };
        assert_eq!(
            scope.root(Some(&a_source)).unwrap(),
            a.path().canonicalize().unwrap()
        );
        assert_eq!(
            scope.root(Some(&b_source)).unwrap_err().code,
            "nchome.scopeChanged"
        );
        let changed = BrowseConfig {
            nc_home: Some(b_source.clone()),
            ..scope
        };
        assert_eq!(
            changed.root(Some(&a_source)).unwrap_err().code,
            "nchome.scopeChanged"
        );
        assert_eq!(
            changed.root(None).unwrap(),
            b.path().canonicalize().unwrap()
        );
    }

    #[test]
    fn previews_logs_as_text_and_rejects_binary_contents() {
        let home = tempfile::tempdir().unwrap();
        let root = home.path().canonicalize().unwrap();
        std::fs::write(root.join("nc.log"), b"Started\r\n").unwrap();
        std::fs::write(root.join("image.xml"), b"x\0y").unwrap();
        let file = decode_file(&root, "nc.log", &root).unwrap();
        assert!(file.text.starts_with("Started"));
        assert!(!file.decompiled);
        assert!(decode_file(&root, "image.xml", &root).is_err());
    }
}
