//! The reviewed plan lives in an isolated vendor bridge process. The renderer
//! receives display data and a ticket, so it cannot substitute SQL at execution.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

use crate::app_error::AppError;
use crate::bmf_model::BmfDoc;
use crate::bmf_write::sha256;
use crate::config::{AppConfig, DbConnConfig};
use crate::db_engine::EngineKind;
use crate::java_bridge::Bridge;
use crate::state::AppState;

use super::bmf_cmds::semantic_roots;
use super::db_cmds::{apply_runtime_schema, bridge_env, connect_args, find_conn};

const MAX_COMPONENT_BYTES: u64 = 8 * 1024 * 1024;
const MDP_TIMEOUT: Duration = Duration::from_secs(120);

struct Source {
    path: PathBuf,
    id: String,
    component: String,
    version: i32,
    bytes: Vec<u8>,
    hash: String,
}

pub(crate) struct MdpReview {
    input_path: String,
    path: PathBuf,
    source_hash: String,
    target_hash: String,
    id: String,
    preview: MdpPreview,
    receipt: Option<MdpReceipt>,
    bridge: Option<Arc<Bridge>>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct MdpProvider {
    pub provider: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct MdpStatement {
    pub sql: String,
    pub bindings: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct MdpPlan {
    pub provider: String,
    pub database: String,
    pub schema: String,
    pub user: String,
    pub industry: Option<String>,
    #[serde(rename = "versionType")]
    pub version_type: i32,
    pub steps: Vec<MdpStatement>,
    pub versions: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MdpPreview {
    pub ticket: String,
    pub component: String,
    pub version: i32,
    pub target_id: String,
    pub target_name: String,
    pub studio: String,
    pub plan: MdpPlan,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct MdpReadback {
    pub database: String,
    pub schema: String,
    pub user: String,
    pub versions: Vec<String>,
    pub verified: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct MdpReceipt {
    pub status: String,
    pub applied: usize,
    pub total: usize,
    pub readback: Option<MdpReadback>,
    pub message: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct MdpCurrent {
    pub preview: MdpPreview,
    pub receipt: Option<MdpReceipt>,
}

fn test_oracle(conn: &DbConnConfig) -> Result<(), String> {
    if conn.env != "test" {
        return Err("元数据发布仅向标记为「测试」的已保存连接开放。".into());
    }
    if !conn
        .url
        .trim()
        .to_ascii_lowercase()
        .starts_with("jdbc:oracle:thin:@")
    {
        return Err("当前官方 MDP 发布仅支持 Oracle Thin 连接。".into());
    }
    Ok(())
}

fn target(
    state: &AppState,
    cfg: &AppConfig,
    id: &str,
) -> Result<(DbConnConfig, Vec<String>, String), String> {
    let conn = find_conn(cfg, id)?;
    test_oracle(&conn)?;
    let schema = state
        .db_schemas
        .lock()
        .map_err(|_| "读取当前数据库方案失败".to_string())?
        .get(&conn.id)
        .cloned();
    let conn = apply_runtime_schema(&conn, schema.as_deref());
    let (mode, mut args) = connect_args(cfg, &conn, None, false, EngineKind::Java)?;
    if mode == "connectProp" {
        args.extend([conn.url.clone(), conn.user.clone()]);
    }
    args.insert(0, mode.to_string());
    // The address and effective schema can change while the saved ID stays the same.
    let identity = serde_json::to_vec(&(&conn.url, &conn.user, &args))
        .map_err(|e| format!("记录测试库身份失败：{e}"))?;
    Ok((conn, args, sha256(&identity)))
}

fn checked_source(cfg: &AppConfig, path: &Path, validate: bool) -> Result<Source, String> {
    let actual = path
        .canonicalize()
        .map_err(|e| format!("找不到待发布组件：{e}"))?;
    let is_bmf = actual
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("bmf"));
    if !is_bmf || !actual.is_file() {
        return Err("请选择一份已保存的 .bmf 组件文件。".into());
    }
    if !semantic_roots(cfg)
        .iter()
        .filter_map(|root| root.canonicalize().ok())
        .any(|root| actual.starts_with(root))
    {
        return Err("组件已离开当前工作区或已配置的 NC 元数据范围。".into());
    }
    let mut bytes = Vec::new();
    std::fs::File::open(&actual)
        .and_then(|file| file.take(MAX_COMPONENT_BYTES + 1).read_to_end(&mut bytes))
        .map_err(|e| format!("读取组件失败：{e}"))?;
    if bytes.len() as u64 > MAX_COMPONENT_BYTES {
        return Err("官方发布预演支持最大 8 MiB 的单个组件。".into());
    }
    // Studio uses its own XML parser. Refuse declarations that could give it
    // resources outside the reviewed component.
    if bytes
        .windows(b"<!DOCTYPE".len())
        .any(|part| part.eq_ignore_ascii_case(b"<!DOCTYPE"))
    {
        return Err("组件含外部 XML 声明，无法交给官方发布器。".into());
    }
    let hash = sha256(&bytes);
    let mut doc = BmfDoc::from_bytes(actual.clone(), bytes)?;
    if validate {
        crate::bmf_resolve::enrich(&mut doc, &semantic_roots(cfg));
        if let Some(issue) = crate::bmf_rules::check_doc(&doc, &actual.to_string_lossy())
            .into_iter()
            .find(|issue| issue.severity == "error")
        {
            return Err(format!(
                "组件校验有错误（{}），请先修正再预演。",
                issue.code
            ));
        }
    }
    let component = doc.component;
    if component.name.trim().is_empty()
        || component.id.is_empty()
        || !component
            .id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    {
        return Err("组件 ID 无法供官方发布器验证。".into());
    }
    Ok(Source {
        path: actual,
        id: component.id,
        component: component.name,
        version: component.version,
        bytes: doc.bytes,
        hash,
    })
}

fn studio_path(input: &str) -> Result<String, String> {
    let path = Path::new(input)
        .canonicalize()
        .map_err(|e| format!("读取 UAP Studio 安装目录失败：{e}"))?;
    if !path.is_dir() {
        return Err("请选择 UAP Studio 安装目录。".into());
    }
    // Canonical Windows paths can carry a Win32 namespace prefix that Java 8
    // resolves inconsistently. Reuse the normal display spelling at the bridge.
    Ok(crate::nc_home::strip_verbatim(&path)
        .to_string_lossy()
        .into_owned())
}

fn runner(app: &AppHandle, state: &AppState, cfg: &AppConfig) -> Result<Arc<Bridge>, String> {
    let mut env = bridge_env(app, state, cfg)?;
    env.main_class = "NcMdpBridge".into();
    env.label = "MDP 发布".into();
    Ok(Arc::new(Bridge::new(env)))
}

async fn call<T: serde::de::DeserializeOwned + Send + 'static>(
    bridge: Arc<Bridge>,
    method: &'static str,
    args: Vec<String>,
) -> Result<T, AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        let parts: Vec<_> = args.iter().map(String::as_str).collect();
        let value = bridge
            .call(method, &parts, MDP_TIMEOUT)
            .map_err(|err| AppError::unavailable("mdp.bridge", err.to_string()))?;
        serde_json::from_value(value).map_err(|_| {
            AppError::internal("mdp.invalidResponse", "官方发布器返回了无法识别的结果。")
        })
    })
    .await
    .map_err(|e| AppError::internal("mdp.task", format!("启动 MDP 任务失败：{e}")))?
}

fn bridge_error(error: String) -> AppError {
    AppError::env("mdp.runtime", error)
}

fn studio_error(error: String) -> AppError {
    AppError::input("mdp.studio", error)
}

#[tauri::command]
pub async fn bmf_mdp_probe(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    studio: String,
) -> Result<MdpProvider, AppError> {
    let cfg = state.config.read().await.clone();
    let studio = studio_path(&studio).map_err(studio_error)?;
    call(
        runner(&app, &state, &cfg).map_err(bridge_error)?,
        "probe",
        vec![studio],
    )
    .await
}

#[tauri::command]
pub async fn bmf_mdp_prepare(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    path: String,
    studio: String,
    id: String,
) -> Result<MdpPreview, AppError> {
    let mut slot = state.mdp_review.lock().await;
    let cfg = state.config.read().await.clone();
    let (conn, login, target_hash) =
        target(&state, &cfg, &id).map_err(|e| AppError::input("mdp.target", e))?;
    let studio = studio_path(&studio).map_err(studio_error)?;
    let bridge = runner(&app, &state, &cfg).map_err(bridge_error)?;
    let source_path = path.clone();
    let source = tauri::async_runtime::spawn_blocking(move || {
        checked_source(&cfg, Path::new(&source_path), true)
    })
    .await
    .map_err(|e| AppError::internal("mdp.task", format!("校验待发布组件失败：{e}")))?
    .map_err(|e| AppError::data("mdp.component", e))?;
    let mut args = vec![
        studio.clone(),
        source
            .path
            .file_name()
            .ok_or_else(|| AppError::input("mdp.component", "组件没有文件名"))?
            .to_string_lossy()
            .into_owned(),
        STANDARD.encode(&source.bytes),
        source.id.clone(),
        source.version.to_string(),
    ];
    args.extend(login);
    let plan = call(bridge.clone(), "prepare", args).await?;
    let clock = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let preview = MdpPreview {
        ticket: format!("{:x}-{}", clock.as_nanos(), &source.hash[..16]),
        component: source.component,
        version: source.version,
        target_id: conn.id,
        target_name: conn.name,
        studio,
        plan,
    };
    *slot = Some(MdpReview {
        input_path: path,
        path: source.path,
        source_hash: source.hash,
        target_hash,
        id: source.id,
        preview: preview.clone(),
        receipt: None,
        bridge: Some(bridge),
    });
    Ok(preview)
}

impl MdpReview {
    fn match_target(&self, state: &AppState, cfg: &AppConfig) -> Result<Vec<String>, AppError> {
        let (_, login, matching) = target(state, cfg, &self.preview.target_id)
            .map_err(|e| AppError::input("mdp.target", e))?;
        if matching != self.target_hash {
            return Err(AppError::input(
                "mdp.reviewChanged",
                "测试连接或当前 Schema 已变化，请重新预演。",
            ));
        }
        Ok(login)
    }

    fn verify_readback(&self, readback: &mut MdpReadback, status: &str) {
        let plan = &self.preview.plan;
        // After an uncertain commit, only a newly observed registration counts as evidence.
        readback.verified &= readback.database == plan.database
            && readback.schema == plan.schema
            && readback.user == plan.user
            && (status == "published"
                || status == "unknown"
                    && !plan.versions.contains(&self.preview.version.to_string()));
    }
}

#[tauri::command]
pub async fn bmf_mdp_publish(
    state: State<'_, Arc<AppState>>,
    ticket: String,
    confirmation: String,
) -> Result<MdpReceipt, AppError> {
    let mut slot = state.mdp_review.lock().await;
    let review = slot
        .as_mut()
        .filter(|plan| plan.preview.ticket == ticket)
        .ok_or_else(|| AppError::input("mdp.reviewChanged", "发布预演已失效，请重新预演。"))?;
    if confirmation.trim() != review.preview.component {
        return Err(AppError::input(
            "mdp.confirmation",
            "请核对并输入预演中的组件名。",
        ));
    }
    if review.preview.plan.steps.is_empty() {
        return Err(AppError::input(
            "mdp.emptyPlan",
            "官方发布器未生成变更语句。",
        ));
    }
    let cfg = state.config.read().await.clone();
    let login = review.match_target(&state, &cfg)?;
    let path = review.path.clone();
    let current = tauri::async_runtime::spawn_blocking(move || checked_source(&cfg, &path, false))
        .await
        .map_err(|e| AppError::internal("mdp.task", format!("重新读取组件失败：{e}")))?
        .map_err(|e| AppError::data("mdp.component", e))?;
    if current.hash != review.source_hash {
        return Err(AppError::input(
            "mdp.reviewChanged",
            "组件内容已变化，请重新预演。",
        ));
    }
    let mut args = vec![review.id.clone()];
    args.extend(login);
    // Consume before dispatch. A lost response must never lead to repeating writes.
    let bridge = review.bridge.take().ok_or_else(|| {
        AppError::input(
            "mdp.reviewUsed",
            "该计划已发起发布，请使用回读确认库内结果。",
        )
    })?;
    let mut receipt: MdpReceipt =
        call(bridge, "apply", args)
            .await
            .unwrap_or_else(|error| MdpReceipt {
                status: "unknown".into(),
                applied: 0,
                total: review.preview.plan.steps.len(),
                readback: None,
                message: Some(error.detail),
            });
    if let Some(readback) = receipt.readback.as_mut() {
        review.verify_readback(readback, &receipt.status);
    }
    review.receipt = Some(receipt.clone());
    Ok(receipt)
}

#[tauri::command]
pub async fn bmf_mdp_readback(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    ticket: String,
) -> Result<MdpReadback, AppError> {
    let mut slot = state.mdp_review.lock().await;
    let review = slot
        .as_mut()
        .filter(|plan| plan.preview.ticket == ticket && plan.receipt.is_some())
        .ok_or_else(|| {
            AppError::input(
                "mdp.receiptMissing",
                "找不到本次发布记录，请核对组件和目标。",
            )
        })?;
    let cfg = state.config.read().await.clone();
    let mut args = vec![
        review.id.clone(),
        review.preview.version.to_string(),
        review.preview.plan.industry.clone().unwrap_or_default(),
        review.preview.plan.version_type.to_string(),
    ];
    args.extend(review.match_target(&state, &cfg)?);
    let mut readback = call(
        runner(&app, &state, &cfg).map_err(bridge_error)?,
        "readback",
        args,
    )
    .await?;
    let status = review
        .receipt
        .as_ref()
        .map_or("", |receipt| receipt.status.as_str());
    review.verify_readback(&mut readback, status);
    if let Some(receipt) = review.receipt.as_mut() {
        receipt.readback = Some(readback.clone());
    }
    Ok(readback)
}

#[tauri::command]
pub async fn bmf_mdp_current(
    state: State<'_, Arc<AppState>>,
    path: String,
) -> Result<Option<MdpCurrent>, AppError> {
    let slot = state.mdp_review.lock().await;
    Ok(slot
        .as_ref()
        .filter(|plan| plan.input_path == path)
        .map(|review| MdpCurrent {
            preview: review.preview.clone(),
            receipt: review.receipt.clone(),
        }))
}

#[tauri::command]
pub async fn bmf_mdp_discard(
    state: State<'_, Arc<AppState>>,
    ticket: String,
) -> Result<(), AppError> {
    let mut slot = state.mdp_review.lock().await;
    if slot
        .as_ref()
        .is_some_and(|plan| plan.preview.ticket == ticket)
    {
        *slot = None;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn publish_only_allows_saved_oracle_test_targets() {
        let mut conn: DbConnConfig = serde_json::from_value(serde_json::json!({
            "id": "oracle", "name": "测试", "source": "manual", "env": "test",
            "url": "jdbc:oracle:thin:@//example.test:1521/NC"
        }))
        .unwrap();
        assert!(test_oracle(&conn).is_ok());
        conn.env = "prod".into();
        assert!(test_oracle(&conn).is_err());
        conn.env = "test".into();
        conn.url = "jdbc:postgresql://example.test/nc".into();
        assert!(test_oracle(&conn).is_err());
    }
}
