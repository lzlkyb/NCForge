//! FTP 命令层：只做取配置、调 `ftp` 模块、改配置。连接、传输和本地文件操作都在 `crate::ftp`。
//! 密码明文只在单次命令的内存里，不回给前端。前端只传「目录 + 名字」，路径在后端拼。

use std::collections::HashSet;
use std::path::Path;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

use crate::app_error::AppError;
use crate::config::AppConfig;
use crate::ftp::launch::{self, Artifact, Record, Submission};
use crate::ftp::local::{self, Listing};
use crate::ftp::paths::{check_name, check_suffix, join, normalize_dir, parent};
use crate::ftp::plan::{self, Conflict};
use crate::ftp::remote::{self, Connected, Remote};
use crate::ftp::session;
use crate::ftp::store::{self, FtpConfig, FtpConflict, FtpServer, FtpServerInput};
use crate::ftp::transfer::{self, Direction, Job, Pick, Rule, Transfer};
use crate::state::AppState;
use crate::svn_cred::secret;

type State<'a> = tauri::State<'a, Arc<AppState>>;

/// 改配置。闭包里的业务错误原样带出来，不压成字符串。
async fn edit(
    state: &AppState,
    f: impl FnOnce(&mut AppConfig) -> Result<(), AppError>,
) -> Result<AppConfig, AppError> {
    let mut failed = None;
    let saved = state
        .update_config(|cfg| {
            f(cfg).map_err(|e| {
                let text = e.detail.clone();
                failed = Some(e);
                text
            })
        })
        .await;
    match (saved, failed) {
        (_, Some(e)) => Err(e),
        (Ok(cfg), None) => Ok(cfg),
        (Err(e), None) => Err(AppError::env("config.save", e)),
    }
}

/// 连接与文件操作都是阻塞的，放到阻塞线程里跑。
async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| AppError::internal("ftp.task", format!("后台任务异常退出：{e}")))?
}

async fn server(state: &AppState, id: &str) -> Result<FtpServer, AppError> {
    store::find(&*state.config.read().await, id).cloned()
}

fn open_password(s: &FtpServer) -> Result<String, AppError> {
    let stored = s.password_dpapi.as_deref().ok_or_else(|| {
        AppError::input(
            "ftp.noPassword",
            format!("FTP 环境「{}」还没有保存密码", s.name),
        )
    })?;
    secret::open(stored).map_err(|e| {
        AppError::env(
            "ftp.passwordUnreadable",
            format!("FTP 环境「{}」的密码解不开：{e}", s.name),
        )
        .with_hint("换电脑或换 Windows 账号后会这样，请到设置里重新填写密码")
    })
}

/// 用浏览连接做一件事。密码只在需要重连时才解开。
async fn on_server<T: Send + 'static>(
    state: &AppState,
    id: &str,
    f: impl FnOnce(&mut dyn Remote) -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    let s = server(state, id).await?;
    blocking(move || session::with(&s, || open_password(&s), f)).await
}

/// FTP 环境列表和同名文件处理方式，密码密文已换成占位。
#[tauri::command]
pub async fn ftp_servers(state: State<'_>) -> Result<FtpConfig, AppError> {
    Ok(FtpConfig::of(&*state.config.read().await))
}

/// 新增或编辑。新密码存不下就报错，不能让用户以为存上了。
#[tauri::command]
pub async fn ftp_server_save(
    state: State<'_>,
    input: FtpServerInput,
) -> Result<FtpConfig, AppError> {
    let sealed = input
        .typed_password()
        .map(|p| {
            secret::seal(p)
                .map_err(|e| AppError::env("ftp.passwordSave", format!("密码没能保存到本机：{e}")))
        })
        .transpose()?;
    let mut replaced = None;
    let cfg = edit(&state, |cfg| {
        let mut next = store::normalize(&input, &cfg.ftp_servers)?;
        next.id = input.id.clone().unwrap_or_else(store::new_id);
        next.password_dpapi = sealed;
        match input.id.as_deref() {
            Some(id) => {
                let old = cfg
                    .ftp_servers
                    .iter_mut()
                    .find(|s| s.id == id)
                    .ok_or_else(store::gone)?;
                if next.password_dpapi.is_none() {
                    store::check_saved_account(old, &next)?;
                    next.password_dpapi = old.password_dpapi.take();
                } else {
                    replaced = old.password_dpapi.take();
                }
                if !store::same_endpoint(old, &next) && next.fingerprint == old.fingerprint {
                    next.fingerprint = None;
                }
                *old = next;
            }
            None => cfg.ftp_servers.push(next),
        }
        Ok(())
    })
    .await?;
    if let Some(old) = replaced {
        secret::forget(&old);
    }
    if let Some(id) = &input.id {
        session::forget(id);
    }
    Ok(FtpConfig::of(&cfg))
}

#[tauri::command]
pub async fn ftp_server_delete(state: State<'_>, id: String) -> Result<FtpConfig, AppError> {
    let mut removed = None;
    let cfg = edit(&state, |cfg| {
        if let Some(pos) = cfg.ftp_servers.iter().position(|s| s.id == id) {
            removed = cfg.ftp_servers.remove(pos).password_dpapi;
        }
        Ok(())
    })
    .await?;
    if let Some(old) = removed {
        secret::forget(&old);
    }
    session::forget(&id);
    Ok(FtpConfig::of(&cfg))
}

#[tauri::command]
pub async fn ftp_policy_set(state: State<'_>, policy: FtpConflict) -> Result<FtpConfig, AppError> {
    let cfg = edit(&state, |cfg| {
        cfg.ftp_conflict = policy;
        Ok(())
    })
    .await?;
    Ok(FtpConfig::of(&cfg))
}

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum FtpTestResult {
    Ok {
        text: String,
    },
    /// 服务器指纹没确认过（`changed` = 和表单里已信任的不一样），等用户核对。
    Untrusted {
        fingerprint: String,
        changed: bool,
    },
}

/// 测试连接：用表单里的值（可以还没保存）登录，并查默认目录在不在。
/// 不往服务器写探测文件。密码没填时用已保存的那份。
#[tauri::command]
pub async fn ftp_server_test(
    state: State<'_>,
    input: FtpServerInput,
) -> Result<FtpTestResult, AppError> {
    let (server, password) = {
        let cfg = state.config.read().await;
        let server = store::normalize(&input, &cfg.ftp_servers)?;
        let password = match (input.typed_password(), input.id.as_deref()) {
            (Some(p), _) => p.to_string(),
            (None, Some(id)) => {
                let old = store::find(&cfg, id)?;
                store::check_saved_account(old, &server)?;
                open_password(old)?
            }
            (None, None) => return Err(AppError::input("ftp.noPassword", "请填写密码")),
        };
        (server, password)
    };
    blocking(move || match remote::connect(&server, &password)? {
        Connected::Untrusted(fingerprint) => Ok(FtpTestResult::Untrusted {
            fingerprint,
            changed: server.fingerprint.is_some(),
        }),
        Connected::Ready(mut r) => {
            let home = server.home();
            if !r.dir_exists(home)? {
                return Err(AppError::input(
                    "ftp.root",
                    format!("已登录，但默认目录 {home} 不存在"),
                ));
            }
            Ok(FtpTestResult::Ok {
                text: format!(
                    "连接正常：已登录，{home} 存在（文件名编码 {}）",
                    r.encoding_label()
                ),
            })
        }
    })
    .await
}

// ─── 本地栏 ───

#[tauri::command]
pub fn ftp_local_home() -> String {
    local::home()
}

#[tauri::command]
pub async fn ftp_local_list(path: String) -> Result<Listing, AppError> {
    blocking(move || local::list(&path)).await
}

#[tauri::command]
pub async fn ftp_local_rename(dir: String, from: String, to: String) -> Result<(), AppError> {
    blocking(move || local::rename(&dir, &from, &to)).await
}

#[tauri::command]
pub async fn ftp_local_mkdir(dir: String, name: String) -> Result<String, AppError> {
    blocking(move || local::mkdir(&dir, &name)).await
}

/// 在资源管理器里打开：目录直接打开，文件打开所在目录并选中它。
/// 文件不用 open_path：那是 ShellExecute，遇到 exe / bat 会直接运行。
#[tauri::command]
pub async fn ftp_local_open(
    app: tauri::AppHandle,
    dir: String,
    name: Option<String>,
) -> Result<(), AppError> {
    use tauri_plugin_opener::OpenerExt;
    let (path, is_dir) = blocking(move || local::open_target(&dir, name.as_deref())).await?;
    let opened = if is_dir {
        app.opener().open_path(path.to_string_lossy(), None::<&str>)
    } else {
        app.opener().reveal_item_in_dir(&path)
    };
    opened.map_err(|e| AppError::env("ftp.open", format!("打开 {} 失败：{e}", path.display())))
}

#[tauri::command]
pub async fn ftp_local_ensure_dir(base: String, parts: Vec<String>) -> Result<String, AppError> {
    blocking(move || local::ensure_dir(&base, &parts)).await
}

#[tauri::command]
pub async fn ftp_local_trash(dir: String, names: Vec<String>) -> Result<(), AppError> {
    blocking(move || local::trash(&dir, &names)).await
}

// ─── 远程栏 ───

#[tauri::command]
pub async fn ftp_list(
    state: State<'_>,
    server_id: String,
    path: String,
) -> Result<Listing, AppError> {
    let path = normalize_dir(&path)?;
    on_server(&state, &server_id, move |r| {
        Ok(Listing {
            entries: r.list(&path)?,
            parent: parent(&path),
            path,
        })
    })
    .await
}

/// 逐级建目录，已有的跳过：一键上传到「默认目录/年/月日」前先建好，查同名和右栏跳过去都用得上。
#[tauri::command]
pub async fn ftp_ensure_dir(
    state: State<'_>,
    server_id: String,
    dir: String,
) -> Result<(), AppError> {
    let dir = normalize_dir(&dir)?;
    on_server(&state, &server_id, move |r| remote::ensure_dir(r, &dir)).await
}

/// 一键上传选文件（可多选）；取消返回空列表。与 `pick_file` 同一套约束：对话框由后端拉起。
#[tauri::command]
pub async fn ftp_pick_files(app: tauri::AppHandle) -> Result<Vec<String>, AppError> {
    blocking(move || {
        let mut dialog = app.dialog().file().set_title("选择要上传的文件");
        if let Some(w) = app.get_webview_window("main") {
            dialog = dialog.set_parent(&w);
        }
        Ok(dialog
            .blocking_pick_files()
            .unwrap_or_default()
            .into_iter()
            .map(|p| p.simplified().to_string())
            .collect())
    })
    .await
}

fn exists_error(name: &str) -> AppError {
    AppError::input("ftp.exists", format!("「{name}」已经存在"))
}

/// 新建和改名前先查同名：不少 FTP 服务器改名时会直接盖掉已有文件。
fn taken(r: &mut dyn Remote, dir: &str, name: &str) -> Result<bool, AppError> {
    Ok(r.list(dir)?.iter().any(|e| e.name == name))
}

#[tauri::command]
pub async fn ftp_mkdir(
    state: State<'_>,
    server_id: String,
    dir: String,
    name: String,
) -> Result<(), AppError> {
    check_name(&name)?;
    let dir = normalize_dir(&dir)?;
    on_server(&state, &server_id, move |r| {
        if taken(r, &dir, &name)? {
            return Err(exists_error(&name));
        }
        r.make_dir(&join(&dir, &name))
    })
    .await
}

#[tauri::command]
pub async fn ftp_rename(
    state: State<'_>,
    server_id: String,
    dir: String,
    from: String,
    to: String,
) -> Result<(), AppError> {
    check_name(&from)?;
    check_name(&to)?;
    let dir = normalize_dir(&dir)?;
    on_server(&state, &server_id, move |r| {
        if taken(r, &dir, &to)? {
            return Err(exists_error(&to));
        }
        r.rename(&join(&dir, &from), &join(&dir, &to))
    })
    .await
}

/// 删除前统计要删多少个文件（文件夹算里面的全部文件），写在确认框里。
#[tauri::command]
pub async fn ftp_count(
    state: State<'_>,
    server_id: String,
    dir: String,
    picks: Vec<Pick>,
) -> Result<usize, AppError> {
    let dir = normalize_dir(&dir)?;
    picks.iter().try_for_each(|p| check_name(&p.name))?;
    on_server(&state, &server_id, move |r| {
        picks.iter().try_fold(0, |n, p| {
            Ok(n + if p.is_dir {
                remote::walk(r, &join(&dir, &p.name))?.files.len()
            } else {
                1
            })
        })
    })
    .await
}

#[tauri::command]
pub async fn ftp_delete(
    state: State<'_>,
    server_id: String,
    dir: String,
    picks: Vec<Pick>,
) -> Result<(), AppError> {
    let dir = normalize_dir(&dir)?;
    picks.iter().try_for_each(|p| check_name(&p.name))?;
    on_server(&state, &server_id, move |r| {
        for p in &picks {
            let path = join(&dir, &p.name);
            if p.is_dir {
                remote::remove_tree(r, &path)?;
            } else {
                r.remove(&path)?;
            }
        }
        Ok(())
    })
    .await
}

// ─── 传输 ───

/// 一次传输：上传时从本地目录到远程目录，下载反过来。
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferRequest {
    pub server_id: String,
    pub direction: Direction,
    pub from_dir: String,
    pub picks: Vec<Pick>,
    pub to_dir: String,
    /// 上传文件名后缀，前端按环境的模板和本机时间渲染好；查同名和入队传同一个值。
    #[serde(default)]
    pub suffix: String,
}

impl TransferRequest {
    /// 校验名字，并把远程那一侧的目录规整好。
    fn checked(mut self) -> Result<Self, AppError> {
        self.picks.iter().try_for_each(|p| check_name(&p.name))?;
        match self.direction {
            Direction::Up => {
                check_suffix(&self.suffix)?;
                self.to_dir = normalize_dir(&self.to_dir)?;
                // 本地项按磁盘上的实际类型：从资源管理器拖进来的路径不带这个信息
                for p in &mut self.picks {
                    p.is_dir = Path::new(&self.from_dir).join(&p.name).is_dir();
                }
            }
            Direction::Down => {
                self.from_dir = normalize_dir(&self.from_dir)?;
                self.suffix.clear();
            }
        }
        Ok(self)
    }
}

/// 查同名：设置为「询问」时前端先调这个，有同名就弹窗。
#[tauri::command]
pub async fn ftp_conflicts(
    state: State<'_>,
    req: TransferRequest,
) -> Result<Vec<Conflict>, AppError> {
    let req = req.checked()?;
    let id = req.server_id.clone();
    on_server(&state, &id, move |r| {
        plan::conflicts(
            r,
            req.direction,
            &req.from_dir,
            &req.picks,
            &req.to_dir,
            &req.suffix,
        )
    })
    .await
}

/// 加入传输队列，立即返回；进度走 `ftp:transfers` 事件。
/// `overwrite` 是同名弹窗里选了覆盖的项（只在设置为「询问」时有用）。
#[tauri::command]
pub async fn ftp_enqueue(
    app: tauri::AppHandle,
    state: State<'_>,
    req: TransferRequest,
    overwrite: Vec<String>,
) -> Result<Vec<Transfer>, AppError> {
    let req = req.checked()?;
    if req.picks.is_empty() {
        return Err(AppError::input("ftp.noFiles", "请先选中要传的文件"));
    }
    let s = server(&state, &req.server_id).await?;
    let password = open_password(&s)?;
    let rule = Rule {
        policy: state.config.read().await.ftp_conflict,
        overwrite: overwrite.into_iter().collect::<HashSet<_>>(),
    };
    let jobs = req
        .picks
        .into_iter()
        .map(|pick| Job {
            server: s.clone(),
            password: password.clone(),
            direction: req.direction,
            from_dir: req.from_dir.clone(),
            pick,
            to_dir: req.to_dir.clone(),
            rule: rule.clone(),
            suffix: req.suffix.clone(),
        })
        .collect();
    Ok(transfer::enqueue(Arc::new(app), jobs))
}

#[tauri::command]
pub fn ftp_transfers() -> Vec<Transfer> {
    transfer::snapshot()
}

#[tauri::command]
pub fn ftp_cancel(app: tauri::AppHandle) {
    transfer::cancel(&app);
}

#[tauri::command]
pub fn ftp_clear(app: tauri::AppHandle) {
    transfer::clear(&app);
}

#[tauri::command]
pub async fn launch_history(state: State<'_>) -> Result<Vec<Record>, AppError> {
    let dir = state.config_dir.clone();
    blocking(move || launch::history(&dir)).await
}

#[tauri::command]
pub async fn launch_inspect(path: String) -> Result<Artifact, AppError> {
    blocking(move || launch::inspect_zip(path)).await
}

#[tauri::command]
pub async fn launch_submit(state: State<'_>, input: Submission) -> Result<Record, AppError> {
    let dir = state.config_dir.clone();
    let s = server(&state, &input.server.id).await?;
    let mut expected = input.server.clone();
    expected.password_dpapi.clone_from(&s.password_dpapi);
    if expected != s {
        return Err(AppError::input(
            "launch.changed",
            "上线项目配置已变更，请重新核对",
        ));
    }
    blocking(move || {
        static SUBMIT: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _guard = SUBMIT.lock().unwrap_or_else(|e| e.into_inner());
        if launch::history(&dir)?.iter().any(|row| {
            row.file.sha == input.file.sha
                && row.submission.as_ref().is_some_and(|r| r.project == s.id)
        }) {
            return Err(AppError::input(
                "launch.duplicate",
                "此版本已提交到该项目，请查看上线目录",
            ));
        }
        let mut record = session::with(
            &s,
            || open_password(&s),
            |r| launch::publish(r, &dir, input),
        )?;
        if let Err(e) = launch::append(&dir, vec![record.clone()]) {
            record.detail = format!("已上传，本机记录保存失败：{}", e.detail);
        }
        Ok(record)
    })
    .await
}
