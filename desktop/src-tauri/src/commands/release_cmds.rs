//! 发版服务连接器命令层（Issue #2）。
//!
//! 协议、签名与 HTTP 在 `release_client`，重启等待在 `release_wait`；这里只做取配置、
//! 解密钥、读补丁包、改配置。密钥明文只在单次命令的内存里存在，不回给前端。

use std::future::Future;
use std::path::Path;
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::app_error::AppError;
use crate::config::{AppConfig, ReleaseEnvConfig};
use crate::ftp::launch::Artifact;
mod artifacts;
use crate::release_client::{self, Bill, Endpoint, Reply, ZipRow, MAX_SUBMIT_BYTES};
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
    /// 上次提交选的是「按顺序发」。
    pub serial: bool,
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

/// 提交对话框的一行。`env_id` 是「部署到」选的环境，`None` = 所有环境。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseRowInput {
    pub path: String,
    pub env_id: Option<String>,
    pub questionid: String,
    pub tester: String,
    pub note: String,
}

/// 一个环境的提交 / 重启结果。一个环境失败不影响其它环境，所以按环境各报各的。
/// 发出了重启的环境已加进重启等待，进度看 `release:wait` 事件。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseEnvResult {
    pub env_id: String,
    pub name: String,
    pub ok: bool,
    /// 成功时是服务端的回复，失败时是错误详情。
    pub msg: String,
    /// 失败但请求已到或可能已到服务端（除了连不上都算），单据可能已建好。
    pub uncertain: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub artifacts: Vec<Artifact>,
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
    ReleaseEnvs {
        envs,
        serial: cfg.release_send_serial,
    }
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

fn endpoint_of(env: &ReleaseEnvConfig) -> Result<Endpoint, AppError> {
    Ok(Endpoint {
        url: env.url.clone(),
        user: env.user.clone(),
        secret: open_secret(env)?,
    })
}

async fn endpoint(state: &AppState, env_id: &str) -> Result<Endpoint, AppError> {
    endpoint_of(find_env(&*state.config.read().await, env_id)?)
}

/// 要发往的一个环境：密钥已解开。
struct Target {
    id: String,
    name: String,
    ep: Endpoint,
}

fn target_of(env: &ReleaseEnvConfig) -> Result<Target, AppError> {
    Ok(Target {
        id: env.id.clone(),
        name: env.name.clone(),
        ep: endpoint_of(env)?,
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

fn file_name(path: &str) -> String {
    Path::new(path.trim())
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// 按每行的「部署到」分组：返回 `(环境下标, 行下标)`，按设置里的环境顺序，没有行的环境跳过。
/// 选的环境已被删掉就报错，不能悄悄当成「所有环境」。
pub fn plan(
    envs: &[ReleaseEnvConfig],
    rows: &[ReleaseRowInput],
) -> Result<Vec<(usize, Vec<usize>)>, AppError> {
    if rows.is_empty() {
        return Err(AppError::input("release.noRows", "至少要有一个补丁包"));
    }
    if envs.is_empty() {
        return Err(AppError::input("release.noEnv", "请先到设置里添加发版环境"));
    }
    let gone = rows.iter().find(|r| {
        r.env_id
            .as_ref()
            .is_some_and(|id| envs.iter().all(|e| &e.id != id))
    });
    if let Some(r) = gone {
        return Err(AppError::input(
            "release.envGone",
            format!(
                "补丁「{}」选的环境已经不存在，请重新选择「部署到」",
                file_name(&r.path)
            ),
        ));
    }
    let groups: Vec<(usize, Vec<usize>)> = envs
        .iter()
        .enumerate()
        .map(|(i, e)| {
            let picked = rows
                .iter()
                .enumerate()
                .filter(|(_, r)| r.env_id.as_ref().is_none_or(|id| id == &e.id))
                .map(|(j, _)| j)
                .collect();
            (i, picked)
        })
        .filter(|(_, picked): &(usize, Vec<usize>)| !picked.is_empty())
        .collect();
    check_endpoints(groups.iter().map(|(i, _)| &envs[*i]))?;
    Ok(groups)
}

/// 按实际请求的 URL 去重，统一主机大小写和默认端口，同时保留路径的大小写。
fn check_endpoints<'a>(
    envs: impl IntoIterator<Item = &'a ReleaseEnvConfig>,
) -> Result<(), AppError> {
    let mut seen = std::collections::HashMap::new();
    for env in envs {
        let mut url = url::Url::parse(&release_client::service_url(&env.url)).map_err(|_| {
            AppError::input(
                "release.envUrl",
                format!("环境「{}」的服务地址无效", env.name),
            )
        })?;
        url.set_fragment(None);
        if let Some(other) = seen.insert(url, &env.name) {
            return Err(AppError::input(
                "release.envDuplicate",
                format!(
                    "环境「{other}」和「{}」指向同一服务地址，请只选择其中一个环境",
                    env.name
                ),
            ));
        }
    }
    Ok(())
}

/// 读补丁包并校验行。在阻塞线程里跑：包可能有几十 MB。
pub fn read_rows(rows: Vec<ReleaseRowInput>) -> Result<Vec<ZipRow>, AppError> {
    rows.into_iter()
        .map(|r| {
            let filename = file_name(&r.path);
            if !filename.to_ascii_lowercase().ends_with(".zip") {
                return Err(AppError::input(
                    "release.notZip",
                    format!("只能提交 zip 补丁包：{}", r.path),
                ));
            }
            let path = Path::new(r.path.trim());
            let data = std::fs::read(path)
                .map_err(|e| AppError::io(&format!("读取补丁包 {}", path.display()), e))?;
            Ok(ZipRow {
                filename,
                questionid: r.questionid.trim().to_string(),
                tester: r.tester.trim().to_string(),
                note: r.note.trim().to_string(),
                data,
            })
        })
        .collect()
}

/// 发往一个环境的包合计不能超过 [`MAX_SUBMIT_BYTES`]。
pub fn check_size(name: &str, rows: &[&ZipRow]) -> Result<(), AppError> {
    const MB: f64 = 1024.0 * 1024.0;
    let total: u64 = rows.iter().map(|r| r.data.len() as u64).sum();
    if total > MAX_SUBMIT_BYTES {
        return Err(AppError::input(
            "release.tooLarge",
            format!(
                "发往「{name}」的补丁包合计 {:.1} MB，超过 {} MB，请分几次提交",
                total as f64 / MB,
                MAX_SUBMIT_BYTES as f64 / MB
            ),
        ));
    }
    Ok(())
}

/// 收一个环境的回复：成功且发出了重启，就把它加进重启等待。
fn settle(app: &tauri::AppHandle, t: &Target, reply: Result<Reply, AppError>) -> ReleaseEnvResult {
    let (ok, msg, uncertain) = match reply {
        Ok(reply) => {
            if let Some(w) = release_client::wait_target(&t.name, &t.ep.url, &reply) {
                release_wait::add(app, w);
            }
            (true, reply.msg, false)
        }
        // 只有连不上能确定没建单。`flag` 不是 Y 也不行：服务端可能在建单之后的审批、部署环节才失败。
        Err(e) => {
            let uncertain = e.code != "release.unreachable";
            (false, e.detail, uncertain)
        }
    };
    ReleaseEnvResult {
        env_id: t.id.clone(),
        name: t.name.clone(),
        ok,
        msg,
        uncertain,
        artifacts: vec![],
    }
}

/// 等完所有环境：`serial` 时上一个回复了才发下一个，否则同时发。
/// 收 `Vec` 而不是迭代器：带闭包的 `Map` 跨 await 持有时，编译器证不出命令的 future 是 `Send`（高阶生命周期的已知限制）。
async fn run_all<F: Future<Output = ReleaseEnvResult>>(
    sends: Vec<F>,
    serial: bool,
) -> Vec<ReleaseEnvResult> {
    if !serial {
        return futures_util::future::join_all(sends).await;
    }
    let mut out = Vec::new();
    for send in sends {
        out.push(send.await);
    }
    out
}

/// 提交发版：每个环境只发「部署到」选了它或「所有环境」的行。
/// 环境、密钥、补丁包与大小全部校验通过才开始发，任何一项不过就一个都不发；
/// 开始发之后按环境各报各的结果。服务端在测试环境会同步部署后才返回，所以超时给到 30 分钟。
#[tauri::command]
pub async fn release_submit(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    memo: String,
    restart: bool,
    serial: bool,
    rows: Vec<ReleaseRowInput>,
) -> Result<Vec<ReleaseEnvResult>, AppError> {
    let (groups, targets) = {
        let cfg = state.config.read().await;
        let groups = plan(&cfg.release_envs, &rows)?;
        let targets = groups
            .iter()
            .map(|(i, _)| target_of(&cfg.release_envs[*i]))
            .collect::<Result<Vec<_>, _>>()?;
        (groups, targets)
    };
    let description = memo.clone();
    let (zips, files) =
        tauri::async_runtime::spawn_blocking(move || artifacts::prepare(rows, &description))
            .await
            .map_err(|e| {
                AppError::internal("release.task", format!("读取补丁包的后台任务异常退出：{e}"))
            })??;
    let sends: Vec<(&Target, Vec<&ZipRow>)> = targets
        .iter()
        .zip(&groups)
        .map(|(t, (_, picked))| (t, picked.iter().map(|&j| &zips[j]).collect()))
        .collect();
    for (t, rows) in &sends {
        check_size(&t.name, rows)?;
    }
    let (app, memo) = (&app, memo.trim());
    let mut results = run_all(
        sends
            .iter()
            .map(|(t, rows)| async move {
                let body = release_client::submit_body(memo, restart, rows);
                let reply = release_client::call(&t.ep, body, release_client::SUBMIT_TIMEOUT).await;
                settle(app, t, reply)
            })
            .collect(),
        serial,
    )
    .await;
    artifacts::remember(state.config_dir.clone(), &files, &groups, &mut results).await;
    if state.config.read().await.release_send_serial != serial {
        // 记住发送方式只是方便：写不进配置不影响已经发出的提交。
        if let Err(e) = save(&state, |cfg| {
            cfg.release_send_serial = serial;
            Ok(())
        })
        .await
        {
            log::warn!("记住发版发送方式失败：{e}");
        }
    }
    Ok(results)
}

fn restart_targets(cfg: &AppConfig, ids: &[String]) -> Result<Vec<Target>, AppError> {
    if ids.is_empty() {
        return Err(AppError::input("release.noEnv", "请勾选要重启的环境"));
    }
    let envs = ids
        .iter()
        .map(|id| find_env(cfg, id))
        .collect::<Result<Vec<_>, _>>()?;
    check_endpoints(envs.iter().copied())?;
    envs.into_iter().map(target_of).collect()
}

/// 同时重启勾选的测试环境。是否允许由服务端决定（生产环境会拒绝），客户端不按环境名猜。
#[tauri::command]
pub async fn release_restart(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    env_ids: Vec<String>,
) -> Result<Vec<ReleaseEnvResult>, AppError> {
    let targets = restart_targets(&*state.config.read().await, &env_ids)?;
    let app = &app;
    Ok(run_all(
        targets
            .iter()
            .map(|t| async move {
                let reply = release_client::call(
                    &t.ep,
                    release_client::restart_body(),
                    release_client::QUICK_TIMEOUT,
                )
                .await;
                settle(app, t, reply)
            })
            .collect(),
        false,
    )
    .await)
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

    fn row(path: &str, env_id: Option<&str>) -> ReleaseRowInput {
        ReleaseRowInput {
            path: path.into(),
            env_id: env_id.map(str::to_string),
            questionid: String::new(),
            tester: String::new(),
            note: String::new(),
        }
    }

    fn env_at(id: &str, url: &str) -> ReleaseEnvConfig {
        ReleaseEnvConfig {
            url: url.into(),
            ..env(id, id)
        }
    }

    #[test]
    fn 按部署到分组_所有环境的行发往每个环境_没有行的环境跳过() {
        let envs = [
            env_at("a", "http://a"),
            env_at("b", "http://b"),
            env_at("c", "http://c"),
        ];
        let rows = [row("D:/p1.zip", None), row("D:/p2.zip", Some("b"))];
        assert_eq!(
            plan(&envs, &rows).unwrap(),
            vec![(0, vec![0]), (1, vec![0, 1]), (2, vec![0])]
        );
        let rows = [row("D:/p1.zip", Some("c")), row("D:/p2.zip", Some("a"))];
        assert_eq!(
            plan(&envs, &rows).unwrap(),
            vec![(0, vec![1]), (2, vec![0])],
            "按设置里的环境顺序发"
        );
    }

    #[test]
    fn 分组校验_无行_无环境_选的环境已删_地址重复都一个不发() {
        let envs = [env_at("a", "http://a"), env_at("b", "http://B")];
        assert_eq!(plan(&envs, &[]).unwrap_err().code, "release.noRows");
        assert_eq!(
            plan(&[], &[row("D:/p.zip", None)]).unwrap_err().code,
            "release.noEnv"
        );
        let gone = plan(&envs, &[row("D:/p.zip", Some("gone"))]).unwrap_err();
        assert_eq!(gone.code, "release.envGone");
        assert!(gone.detail.contains("p.zip"));
        let same = [env_at("a", "http://h"), env_at("b", "http://H")];
        assert_eq!(
            plan(&same, &[row("D:/p.zip", None)]).unwrap_err().code,
            "release.envDuplicate"
        );
        assert!(
            plan(&same, &[row("D:/p.zip", Some("a"))]).is_ok(),
            "只发其中一个就不会重复建单"
        );
    }

    #[test]
    fn 提交按实际服务地址去重_默认端口等价_不同端口可共存() {
        let rows = [row("p.zip", None)];
        for (base, same) in [
            ("http://host", "http://HOST:80/"),
            ("https://h", "https://h:443"),
        ] {
            let envs = [env_at("a", base), env_at("b", same)];
            assert_eq!(plan(&envs, &rows).unwrap_err().code, "release.envDuplicate");
        }
        let envs = [env_at("a", "http://h"), env_at("b", "http://h:8080")];
        assert_eq!(plan(&envs, &rows).unwrap().len(), 2);
    }

    #[test]
    fn 重启只检查选中的地址_重复时在解密前拒绝整批() {
        let cfg = AppConfig {
            release_envs: vec![env_at("a", "http://h"), env_at("b", "http://H:80")],
            ..AppConfig::default()
        };
        let code = |ids: &[String]| restart_targets(&cfg, ids).err().unwrap().code;
        assert_eq!(code(&["a".into(), "b".into()]), "release.envDuplicate");
        assert_eq!(code(&["a".into(), "a".into()]), "release.envDuplicate");
        assert_eq!(code(&["a".into()]), "release.noSecret");
    }

    #[test]
    fn 每个环境各自限制合计大小() {
        let zip = |len: u64| ZipRow {
            filename: "p.zip".into(),
            questionid: String::new(),
            tester: String::new(),
            note: String::new(),
            data: vec![0; len as usize],
        };
        let (half, rest) = (zip(MAX_SUBMIT_BYTES / 2), zip(MAX_SUBMIT_BYTES / 2 + 1));
        assert!(check_size("A", &[&half]).is_ok());
        assert!(check_size("A", &[&half, &zip(MAX_SUBMIT_BYTES / 2)]).is_ok());
        let e = check_size("A", &[&half, &rest]).unwrap_err();
        assert_eq!(e.code, "release.tooLarge");
        assert!(e.detail.contains("「A」"));
    }

    #[tokio::test]
    async fn 按顺序发等上一个回复_同时发一起开始_失败的不影响其它环境() {
        let run = |serial| async move {
            let lines = std::sync::Mutex::new(Vec::new());
            let log = &lines;
            let results = run_all(
                ["a", "b"]
                    .map(|id| async move {
                        log.lock().unwrap().push(format!("开始{id}"));
                        tokio::task::yield_now().await;
                        log.lock().unwrap().push(format!("结束{id}"));
                        ReleaseEnvResult {
                            env_id: id.into(),
                            name: id.into(),
                            ok: id == "b",
                            msg: String::new(),
                            uncertain: false,
                            artifacts: vec![],
                        }
                    })
                    .into(),
                serial,
            )
            .await;
            let oks: Vec<bool> = results.iter().map(|r| r.ok).collect();
            assert_eq!(oks, [false, true], "a 失败了 b 照样发，结果按环境顺序");
            lines.into_inner().unwrap().join(",")
        };
        assert_eq!(run(true).await, "开始a,结束a,开始b,结束b");
        assert!(run(false).await.starts_with("开始a,开始b"));
    }

    #[test]
    fn 行校验_只收_zip() {
        assert_eq!(
            read_rows(vec![row("D:/a.rar", None)]).err().unwrap().code,
            "release.notZip"
        );
        let dir = crate::test_support::tmp("release-rows");
        let zip = dir.join("7691_改造.zip");
        std::fs::write(&zip, b"PK").unwrap();
        let rows = read_rows(vec![ReleaseRowInput {
            tester: " 李四 ".into(),
            ..row(zip.to_str().unwrap(), Some("a"))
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
    fn 环境视图不带密文_带上发送方式() {
        let cfg = AppConfig {
            release_envs: vec![ReleaseEnvConfig {
                secret_dpapi: Some("密文".into()),
                ..env("a", "测试")
            }],
            release_send_serial: true,
            ..AppConfig::default()
        };
        let v = view(&cfg);
        assert!(v.envs[0].has_secret);
        assert!(v.serial);
    }
}
