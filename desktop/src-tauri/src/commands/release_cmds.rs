//! 发版服务连接器命令层（Issue #2）。
//!
//! 协议、签名与 HTTP 在 `release_client`，重启等待在 `release_wait`；这里只做取配置、
//! 解密钥、读补丁包、改配置。密钥明文只在单次命令的内存里存在，不回给前端。

use std::path::Path;
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::app_error::AppError;
use crate::config::{AppConfig, ReleaseEnvConfig};
use crate::release_client::{self, Bill, Endpoint, Reply, ZipRow};
use crate::release_wait;
use crate::state::AppState;
use crate::svn_cred::secret;

/// 设置页与补丁页看到的环境：只告诉密钥「有没有」，不带密文。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseEnvView {
    pub id: String,
    pub name: String,
    pub url: String,
    pub user: String,
    pub has_secret: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseEnvs {
    pub envs: Vec<ReleaseEnvView>,
    /// 上次用过的环境；已被删掉时为 `None`。
    pub active: Option<String>,
}

/// 新增或编辑一个环境。`id` 为空 = 新增；`secret` 为空 = 保留原来的密钥。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseEnvInput {
    pub id: Option<String>,
    pub name: String,
    pub url: String,
    pub user: String,
    pub secret: Option<String>,
}

/// 提交对话框的一行。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseRowInput {
    pub path: String,
    pub scope: u8,
    pub questionid: String,
    pub tester: String,
    pub note: String,
}

/// 提交 / 重启的结果。`wait_run` 有值表示已开始等待重启，进度看 `release:wait` 事件。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseOutcome {
    pub msg: String,
    pub wait_run: Option<u64>,
}

fn view(cfg: &AppConfig) -> ReleaseEnvs {
    let envs: Vec<ReleaseEnvView> = cfg
        .release_envs
        .iter()
        .map(|e| ReleaseEnvView {
            id: e.id.clone(),
            name: e.name.clone(),
            url: e.url.clone(),
            user: e.user.clone(),
            has_secret: e.secret_dpapi.is_some(),
        })
        .collect();
    let active = cfg
        .release_env_active
        .clone()
        .filter(|id| envs.iter().any(|e| &e.id == id));
    ReleaseEnvs { envs, active }
}

/// 校验并规整输入：去空白、地址去掉末尾 `/` 和误粘的服务路径。返回 `(名称, 地址, 用户)`。
pub fn normalize(
    input: &ReleaseEnvInput,
    others: &[ReleaseEnvConfig],
) -> Result<(String, String, String), AppError> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err(AppError::input(
            "release.envName",
            "请填写环境名称，如「测试」",
        ));
    }
    let duplicate = others
        .iter()
        .any(|e| Some(&e.id) != input.id.as_ref() && e.name.trim().eq_ignore_ascii_case(name));
    if duplicate {
        return Err(AppError::input(
            "release.envName",
            format!("已经有名为「{name}」的环境"),
        ));
    }
    let url = input.url.trim().trim_end_matches('/');
    let url = url
        .strip_suffix(release_client::SERVICE_PATH)
        .unwrap_or(url)
        .trim_end_matches('/');
    let lower = url.to_ascii_lowercase();
    let host = lower
        .strip_prefix("http://")
        .or_else(|| lower.strip_prefix("https://"));
    if host.is_none_or(str::is_empty) {
        return Err(AppError::input(
            "release.envUrl",
            "服务地址要以 http:// 或 https:// 开头，如 http://主机:端口",
        ));
    }
    let user = input.user.trim();
    if user.is_empty() {
        return Err(AppError::input("release.envUser", "请填写 NC 用户编码"));
    }
    Ok((name.to_string(), url.to_string(), user.to_string()))
}

fn typed_secret(input: &ReleaseEnvInput) -> Option<&str> {
    input
        .secret
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn find_env<'a>(cfg: &'a AppConfig, id: &str) -> Result<&'a ReleaseEnvConfig, AppError> {
    cfg.release_envs.iter().find(|e| e.id == id).ok_or_else(|| {
        AppError::input(
            "release.envGone",
            "这个发版环境已经不存在，请到设置里重新选择",
        )
    })
}

fn open_secret(env: &ReleaseEnvConfig) -> Result<String, AppError> {
    let stored = env.secret_dpapi.as_deref().ok_or_else(|| {
        AppError::input(
            "release.noSecret",
            format!("发版环境「{}」还没有设置个人密钥", env.name),
        )
    })?;
    secret::open(stored).map_err(|e| {
        AppError::env(
            "release.secretUnreadable",
            format!("发版环境「{}」的密钥解不开：{e}", env.name),
        )
        .with_hint("换电脑或换 Windows 账号后会这样，请到设置里重新填写密钥")
    })
}

async fn endpoint(state: &AppState, env_id: &str) -> Result<Endpoint, AppError> {
    let cfg = state.config.read().await;
    let env = find_env(&cfg, env_id)?;
    Ok(Endpoint {
        url: env.url.clone(),
        user: env.user.clone(),
        secret: open_secret(env)?,
    })
}

async fn save(
    state: &AppState,
    edit: impl FnOnce(&mut AppConfig) -> Result<(), String>,
) -> Result<AppConfig, AppError> {
    state
        .update_config(edit)
        .await
        .map_err(|e| AppError::env("config.save", e))
}

fn new_id() -> String {
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("rel-{ms:x}")
}

/// 设置页 / 补丁页：当前的发版环境。
#[tauri::command]
pub async fn release_envs(state: tauri::State<'_, Arc<AppState>>) -> Result<ReleaseEnvs, AppError> {
    Ok(view(&*state.config.read().await))
}

/// 新增或编辑环境。新密钥存不下就报错——不能让用户以为存上了。
#[tauri::command]
pub async fn release_env_save(
    state: tauri::State<'_, Arc<AppState>>,
    input: ReleaseEnvInput,
) -> Result<ReleaseEnvs, AppError> {
    let (name, url, user) = normalize(&input, &state.config.read().await.release_envs)?;
    let sealed = typed_secret(&input)
        .map(|s| {
            secret::seal(s).map_err(|e| {
                AppError::env("release.secretSave", format!("密钥没能保存到本机：{e}"))
            })
        })
        .transpose()?;
    let mut replaced = None;
    let cfg = save(&state, |cfg| {
        match input.id.as_deref() {
            Some(id) => {
                let env = cfg
                    .release_envs
                    .iter_mut()
                    .find(|e| e.id == id)
                    .ok_or("这个发版环境已经被删除")?;
                env.name = name;
                env.url = url;
                env.user = user;
                if let Some(s) = sealed {
                    replaced = env.secret_dpapi.replace(s);
                }
            }
            None => cfg.release_envs.push(ReleaseEnvConfig {
                id: new_id(),
                name,
                url,
                user,
                secret_dpapi: sealed,
            }),
        }
        Ok(())
    })
    .await?;
    if let Some(old) = replaced {
        secret::forget(&old);
    }
    Ok(view(&cfg))
}

#[tauri::command]
pub async fn release_env_delete(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
) -> Result<ReleaseEnvs, AppError> {
    let mut removed = None;
    let cfg = save(&state, |cfg| {
        if let Some(pos) = cfg.release_envs.iter().position(|e| e.id == id) {
            removed = cfg.release_envs.remove(pos).secret_dpapi;
        }
        if cfg.release_env_active.as_deref() == Some(id.as_str()) {
            cfg.release_env_active = None;
        }
        Ok(())
    })
    .await?;
    if let Some(old) = removed {
        secret::forget(&old);
    }
    Ok(view(&cfg))
}

/// 测试连接：用表单里的值（可以还没保存）发一次签名的「最近发版」查询。
/// 密钥没填时用已保存的那份。
#[tauri::command]
pub async fn release_env_test(
    state: tauri::State<'_, Arc<AppState>>,
    input: ReleaseEnvInput,
) -> Result<String, AppError> {
    let (secret, others) = {
        let cfg = state.config.read().await;
        let secret = match (typed_secret(&input), input.id.as_deref()) {
            (Some(s), _) => s.to_string(),
            (None, Some(id)) => open_secret(find_env(&cfg, id)?)?,
            (None, None) => return Err(AppError::input("release.noSecret", "请填写个人密钥")),
        };
        (secret, cfg.release_envs.clone())
    };
    let (_, url, user) = normalize(&input, &others)?;
    let reply = release_client::call(
        &Endpoint { url, user, secret },
        release_client::recent_body(),
        release_client::QUICK_TIMEOUT,
    )
    .await?;
    Ok(format!("连接正常，最近有 {} 张发版单", reply.bills.len()))
}

/// 读补丁包并校验行。在阻塞线程里跑：包可能有几十 MB。
pub fn read_rows(rows: Vec<ReleaseRowInput>) -> Result<Vec<ZipRow>, AppError> {
    if rows.is_empty() {
        return Err(AppError::input("release.noRows", "至少要有一个补丁包"));
    }
    rows.into_iter()
        .map(|r| {
            let path = Path::new(r.path.trim());
            let filename = path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            if !filename.to_ascii_lowercase().ends_with(".zip") {
                return Err(AppError::input(
                    "release.notZip",
                    format!("只能提交 zip 补丁包：{}", r.path),
                ));
            }
            if !(1..=3).contains(&r.scope) {
                return Err(AppError::input(
                    "release.scope",
                    format!("请选择「{filename}」的部署范围"),
                ));
            }
            let data = std::fs::read(path)
                .map_err(|e| AppError::io(&format!("读取补丁包 {}", path.display()), e))?;
            Ok(ZipRow {
                filename,
                scope: r.scope,
                questionid: r.questionid.trim().to_string(),
                tester: r.tester.trim().to_string(),
                note: r.note.trim().to_string(),
                data,
            })
        })
        .collect()
}

fn outcome(app: tauri::AppHandle, env_url: &str, reply: Reply) -> ReleaseOutcome {
    let wait_run = release_wait::start(app, release_client::wait_targets(env_url, &reply));
    ReleaseOutcome {
        msg: reply.msg,
        wait_run,
    }
}

/// 提交发版。服务端在测试环境会同步部署后才返回，所以超时给到 30 分钟。
#[tauri::command]
pub async fn release_submit(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    env_id: String,
    memo: String,
    restart: bool,
    rows: Vec<ReleaseRowInput>,
) -> Result<ReleaseOutcome, AppError> {
    let ep = endpoint(&state, &env_id).await?;
    let rows = tauri::async_runtime::spawn_blocking(move || read_rows(rows))
        .await
        .map_err(|e| {
            AppError::internal("release.task", format!("读取补丁包的后台任务异常退出：{e}"))
        })??;
    let body = release_client::submit_body(memo.trim(), restart, &rows);
    drop(rows);
    let reply = release_client::call(&ep, body, release_client::SUBMIT_TIMEOUT).await?;
    if state.config.read().await.release_env_active.as_deref() != Some(env_id.as_str()) {
        // 记住环境只是方便：写不进配置不影响已经成功的提交。
        if let Err(e) = save(&state, |cfg| {
            cfg.release_env_active = Some(env_id.clone());
            Ok(())
        })
        .await
        {
            log::warn!("记住发版环境失败：{e}");
        }
    }
    Ok(outcome(app, &ep.url, reply))
}

/// 重启测试环境。是否允许由服务端决定（生产环境会拒绝），客户端不按环境名猜。
#[tauri::command]
pub async fn release_restart(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    env_id: String,
    target: String,
) -> Result<ReleaseOutcome, AppError> {
    if !["all", "sx", "hh"].contains(&target.as_str()) {
        return Err(AppError::input(
            "release.target",
            format!("不认识的重启范围：{target}"),
        ));
    }
    let ep = endpoint(&state, &env_id).await?;
    let reply = release_client::call(
        &ep,
        release_client::restart_body(&target),
        release_client::QUICK_TIMEOUT,
    )
    .await?;
    Ok(outcome(app, &ep.url, reply))
}

/// 「最近发版」：当前用户最近 10 张发版单，只读。
#[tauri::command]
pub async fn release_recent(
    state: tauri::State<'_, Arc<AppState>>,
    env_id: String,
) -> Result<Vec<Bill>, AppError> {
    let ep = endpoint(&state, &env_id).await?;
    Ok(release_client::call(
        &ep,
        release_client::recent_body(),
        release_client::QUICK_TIMEOUT,
    )
    .await?
    .bills)
}

/// 停止等待重启（只停止本机的探测，不影响服务器上的重启）。
#[tauri::command]
pub fn release_wait_cancel() -> Result<(), AppError> {
    release_wait::cancel();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(id: Option<&str>, name: &str, url: &str, user: &str) -> ReleaseEnvInput {
        ReleaseEnvInput {
            id: id.map(str::to_string),
            name: name.into(),
            url: url.into(),
            user: user.into(),
            secret: None,
        }
    }

    fn env(id: &str, name: &str) -> ReleaseEnvConfig {
        ReleaseEnvConfig {
            id: id.into(),
            name: name.into(),
            url: "http://h".into(),
            user: "u".into(),
            secret_dpapi: None,
        }
    }

    #[test]
    fn 地址去掉末尾斜杠和误粘的服务路径() {
        let (name, url, user) = normalize(
            &input(
                None,
                " 测试 ",
                " http://h:8080/service/patchtool/ ",
                " dev01 ",
            ),
            &[],
        )
        .unwrap();
        assert_eq!(
            (name.as_str(), url.as_str(), user.as_str()),
            ("测试", "http://h:8080", "dev01")
        );
    }

    #[test]
    fn 输入不全或地址不对要报错() {
        assert_eq!(
            normalize(&input(None, " ", "http://h", "u"), &[])
                .unwrap_err()
                .code,
            "release.envName"
        );
        assert_eq!(
            normalize(&input(None, "测试", "h:8080", "u"), &[])
                .unwrap_err()
                .code,
            "release.envUrl"
        );
        assert_eq!(
            normalize(&input(None, "测试", "http://", "u"), &[])
                .unwrap_err()
                .code,
            "release.envUrl"
        );
        assert_eq!(
            normalize(&input(None, "测试", "http://h", ""), &[])
                .unwrap_err()
                .code,
            "release.envUser"
        );
    }

    #[test]
    fn 名称不能与别的环境重复_但编辑自己可以() {
        let others = [env("a", "Test")];
        assert_eq!(
            normalize(&input(None, "test", "http://h", "u"), &others)
                .unwrap_err()
                .code,
            "release.envName"
        );
        assert!(normalize(&input(Some("a"), "test", "http://h", "u"), &others).is_ok());
    }

    #[test]
    fn 行校验_至少一包_只收_zip_范围必选() {
        assert_eq!(read_rows(vec![]).err().unwrap().code, "release.noRows");
        let row = |path: &str, scope| ReleaseRowInput {
            path: path.into(),
            scope,
            questionid: String::new(),
            tester: String::new(),
            note: String::new(),
        };
        assert_eq!(
            read_rows(vec![row("D:/a.rar", 1)]).err().unwrap().code,
            "release.notZip"
        );
        assert_eq!(
            read_rows(vec![row("D:/a.zip", 0)]).err().unwrap().code,
            "release.scope"
        );
        let dir = crate::test_support::tmp("release-rows");
        let zip = dir.join("7691_改造.zip");
        std::fs::write(&zip, b"PK").unwrap();
        let rows = read_rows(vec![ReleaseRowInput {
            tester: " 李四 ".into(),
            ..row(zip.to_str().unwrap(), 3)
        }])
        .unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(
            (
                rows[0].filename.as_str(),
                rows[0].tester.as_str(),
                rows[0].data.as_slice()
            ),
            ("7691_改造.zip", "李四", &b"PK"[..])
        );
    }

    #[test]
    fn 环境视图不带密文_已删环境不当当前() {
        let cfg = AppConfig {
            release_envs: vec![ReleaseEnvConfig {
                secret_dpapi: Some("密文".into()),
                ..env("a", "测试")
            }],
            release_env_active: Some("gone".into()),
            ..AppConfig::default()
        };
        let v = view(&cfg);
        assert!(v.envs[0].has_secret);
        assert!(v.active.is_none());
    }
}
