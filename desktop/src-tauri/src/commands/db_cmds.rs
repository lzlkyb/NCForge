//! 数据库命令层：多连接、执行任意语句、事务、元数据；以及表结构缓存与出包核对。
//!
//! 约定：
//! 1. **一个连接一个引擎句柄**（`state.db` 按连接 id 存），句柄底下是一条独立的数据库会话。
//!    A 方案后多条会话共用一个 JVM（内存从「每连接 50~70MB」降到「每连接几 MB」），
//!    每条会话在桥里各有一个工作线程，所以一个库上的慢查询仍然不会把另一个库堵住。
//! 2. **读写不在软件里限制**：能不能写由数据库账号权限决定。桥只报告事务状态
//!    （手动提交模式下几条写语句、影响多少行），界面据此提醒。
//! 3. **口令**：prop.xml 来源由桥里的 NC `PropXMLReader` 现解，不经过 Rust、不落盘；
//!    手动来源由用户输一次，DPAPI 加密存本机（与 SVN 凭据同一套）。

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::app_error::{AppError, ErrorClass};
use crate::config::{AppConfig, DbConnConfig};
use crate::db_bridge;
use crate::db_engine::{EngineHandle, EngineKind};
use crate::db_schema;
use crate::sql_refs;
use crate::state::AppState;
use crate::svn_cred;

/// 连库（含握手）留足余量。
pub(crate) const T_CONNECT: Duration = Duration::from_secs(60);
/// 元数据（表清单、DDL、执行计划）。
const T_META: Duration = Duration::from_secs(120);
/// 测试连接用的临时会话名。用完会 `disconnect` + `drop_bridge`，所以**独占**一个键。
pub(crate) const PROBE: &str = "__probe";
/// 只读 NC 配置（解 prop.xml 口令、列数据源）用的临时会话名。
///
/// 🔴 必须和 [`PROBE`] 分开：测试连接收尾会 `drop_bridge(PROBE)`，而首次打开连接列表
/// 的初始化（`propList`）与「测试连接」完全可能同时发生——共用一个键时，一边收尾就把
/// 另一边正在跑的会话拆掉，现象是「第一次能测通，之后偶发会话不存在」。
/// 这条会话不连库（`propCred` / `propList` 只读 NC 文件），所以留着复用是安全的。
pub(crate) const PROBE_CONF: &str = "__probeConf";

// ───────────────────────── 会话槽（A0：多标签独立会话） ─────────────────────────

/// 一条连接上最多几个额外会话槽。**不含 primary**。
///
/// 为什么是 3：`open_cursors` 与服务端会话数都要留余量；更重要的是——超过三四个标签
/// 各跑长查询时，用户自己也分不清哪个事务在哪条会话里，界面会从「不堵」变成「看不懂」。
const MAX_SLOTS: usize = 3;
/// 槽空闲多久回收。关标签时正常释放，这条只兜「标签被异常关掉 / 应用崩溃后的残留」。
const SLOT_IDLE: Duration = Duration::from_secs(600);

/// 槽位的引擎键：primary 用连接 id（保持老行为），额外会话用 `id#N`。
///
/// **只允许数字槽名**：这个键会拼进 Java 桥的会话名与日志，允许任意字符串等于把
/// 前端输入当标识符用。
pub(crate) fn slot_key(id: &str, slot: Option<&str>) -> Result<String, String> {
    match slot.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(id.to_string()),
        Some(s) if s.chars().all(|c| c.is_ascii_digit()) && s.parse::<u64>().is_ok() => {
            Ok(format!("{id}#{s}"))
        }
        Some(s) => Err(code_label("sql", &format!("会话槽名不合法：{s}"))),
    }
}

/// JVM 桥兜底会话的键后缀（P0 能力路由）。
///
/// 它不是会话槽，也不属于 primary：是挂在某个引擎键下面的**临时会话**，只在
/// 「Rust 引擎跑不了这条 REF CURSOR 语句」时出现。命名空间必须与槽分开——
/// `live_slots` 只认数字，`split_slot_key` 先剥这个后缀，两边都把它当「同一条连接」。
const JAVA_SUFFIX: &str = "#java";

/// 某个引擎键对应的兜底会话键（`c1` → `c1#java`，`c1#2` → `c1#2#java`）。
pub(crate) fn java_key(base: &str) -> String {
    format!("{base}{JAVA_SUFFIX}")
}

/// 引擎键 → (连接 id, 槽名)。给退出前的事务探测用：`c1#2` 属于连接 `c1` 的第 2 个槽。
///
/// `c1#java` / `c1#2#java` 是同一连接的兜底会话，归到它所属的那条连接上——
/// 否则退出确认里会冒出「c1#java」这种用户看不懂的假连接。
pub(crate) fn split_slot_key(key: &str) -> (&str, Option<&str>) {
    let key = key.strip_suffix(JAVA_SUFFIX).unwrap_or(key);
    match key.rsplit_once('#') {
        Some((id, slot)) if !id.is_empty() && slot.chars().all(|c| c.is_ascii_digit()) => {
            (id, Some(slot))
        }
        _ => (key, None),
    }
}

/// 槽的最近使用时刻（引擎键 → 时刻）。
///
/// 放模块级 static 而不是 `AppState`：只有这里的回收逻辑读它，没有第二个读者；
/// 存进 AppState 反而要在构造处多加一处默认值，还要在测试里手工清空。
fn slot_touch() -> &'static std::sync::Mutex<std::collections::HashMap<String, Instant>> {
    static TOUCH: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, Instant>>,
    > = std::sync::OnceLock::new();
    TOUCH.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

/// 记一次使用。取不到锁不影响任何功能（最坏是这条槽晚一点被回收）。
fn touch_slot(key: &str) {
    if let Ok(mut m) = slot_touch().lock() {
        m.insert(key.to_string(), Instant::now());
    }
}

fn forget_slot(key: &str) {
    if let Ok(mut m) = slot_touch().lock() {
        m.remove(key);
    }
}

/// 这个连接上现在活着的槽号（升序）。
///
/// **只认数字后缀**：`c1#java`（兜底会话）也在 `{id}#` 下，但它不是槽，
/// 混进来会挤掉用户的会话额度、还会被空闲回收逻辑当成槽去关。
fn live_slots(state: &AppState, id: &str) -> Vec<String> {
    let prefix = format!("{id}#");
    let mut out: Vec<String> = state
        .db
        .lock()
        .map(|m| {
            m.keys()
                .filter_map(|k| k.strip_prefix(&prefix).map(str::to_string))
                .filter(|s| {
                    !s.is_empty()
                        && s.chars().all(|c| c.is_ascii_digit())
                        && s.parse::<u64>().is_ok()
                })
                .collect()
        })
        .unwrap_or_default();
    out.sort();
    out
}

/// 空闲槽的探测超时。与退出前的 `PING_TIMEOUT` 同量级：ping 要拿会话锁，
/// 长查询在跑时会排队，等太久会把「申请一条槽」也拖慢。
const SLOT_PING: Duration = Duration::from_secs(2);

/// 探测结果 → 这条空闲槽能不能收回。
///
/// **超时不算干净**：空闲 10 分钟不等于没人用——跑了 20 分钟的长查询、
/// 或者一个改完就停手的事务，恰恰最容易落在「很闲」那一侧。
fn idle_slot_reclaimable(ping: &Result<Value, String>) -> bool {
    let Ok(v) = ping else {
        return false;
    };
    // 桥返回 `alive:false` 时 tx 里是上一次的残留数据，不能当依据；连接既然断了，收回是安全的。
    if !v.get("alive").and_then(Value::as_bool).unwrap_or(true) {
        return true;
    }
    let tx = v.get("tx");
    let statements = tx
        .and_then(|t| t.get("statements"))
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let auto_commit = tx
        .and_then(|t| t.get("autoCommit"))
        .and_then(Value::as_bool)
        .unwrap_or(true);
    // 只有写语句会累加 statements（DDL 会重置），`>0` 就等价于「有未提交的写入」。
    auto_commit || statements == 0
}

/// 回收空闲超时的槽。**在申请槽时顺手扫一遍**，不起后台线程——
/// 桌面应用里为了回收会话养一个定时器，代价比扫这一眼高得多。
///
/// 收回前先探一次事务：探测失败或有未提交写入就留下并重置计时，
/// 免得每次申请槽都对同一条会话再探一遍。
async fn sweep_idle_slots(state: &AppState, id: &str) {
    let now = Instant::now();
    let stale: Vec<String> = live_slots(state, id)
        .into_iter()
        .filter(|n| {
            let key = format!("{id}#{n}");
            match slot_touch().lock() {
                Ok(m) => m
                    .get(&key)
                    .map(|t| now.duration_since(*t) >= SLOT_IDLE)
                    .unwrap_or(false),
                // 取不到锁就当作还活着：宁可多留一条会话，也不要误杀正在用的
                Err(_) => false,
            }
        })
        .collect();
    if stale.is_empty() {
        return;
    }
    // 并行探测：每条槽自带 SLOT_PING 超时。串行时一个卡住的长查询会把「申请一条
    // 槽」拖到「槽数 × 2 秒」——用户点「新会话」时看到的就是界面卡住，而这里
    // 本来只是顺手扫一眼。
    let probed = futures_util::future::join_all(stale.iter().map(|n| {
        let key = format!("{id}#{n}");
        async move {
            match existing_bridge(state, &key) {
                Ok(h) => (key, Some(call(h, "idlePing", Vec::new(), SLOT_PING).await)),
                Err(_) => (key, None),
            }
        }
    }))
    .await;
    for (key, ping) in probed {
        let Some(ping) = ping else {
            // 拿不到句柄：会话已经不在了，只差登记没清
            forget_slot(&key);
            continue;
        };
        if !idle_slot_reclaimable(&ping) {
            touch_slot(&key);
            continue;
        }
        let Ok(mut touched) = slot_touch().lock() else {
            continue;
        };
        // 探测期间若有人开始使用旧槽，取消这轮回收。
        if touched.get(&key).is_some_and(|last| *last < now) {
            drop_bridge(state, &key);
            drop_bridge(state, &java_key(&key));
            touched.remove(&key);
        }
    }
}

/// 取某个连接上某条会话的引擎键对应的句柄。
///
/// 槽被回收（空闲超 10 分钟 / 断开连接）时要给出**能让用户知道下一步做什么**的错误，
/// 不能复用 primary 的「还没连上」——那会让人以为整个连接掉了。
pub(crate) fn slot_bridge(
    state: &AppState,
    id: &str,
    slot: Option<&str>,
) -> Result<Arc<EngineHandle>, String> {
    let key = slot_key(id, slot)?;
    match existing_bridge(state, &key) {
        Ok(h) => {
            touch_slot(&key);
            Ok(h)
        }
        Err(e) => Err(match slot {
            None => e,
            Some(s) => code_label(
                "slot-gone",
                &format!("标签的独立会话 {s} 已经回收（空闲超过 10 分钟或连接断开），重新执行一次会自动重开"),
            ),
        }),
    }
}

// ───────────────────────── prop.xml（只读解析，不含口令） ─────────────────────────

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PropDb {
    pub url: String,
    pub user: String,
    pub database_type: String,
    /// prop.xml 里 `isEncode=true`：口令是 NC 加密格式（要靠桥里的 PropXMLReader 解）。
    pub password_encoded: bool,
    /// 从哪个文件读到的。
    pub source: String,
}

/// 解析 NC 的 `ierp/bin/prop.xml`，取基础数据源（`isBase=true`，没有就取第一个）。
///
/// 只在「还没有任何连接配置」时给表结构缓存 / 出包核对兜底用；数据库页的连接列表
/// 走桥里的 `propList`（能列出全部数据源）。
pub fn parse_prop(bytes: &[u8], source: &str) -> Result<PropDb, String> {
    let xml = String::from_utf8_lossy(bytes).to_string();
    let blocks = split_data_sources(&xml);
    if blocks.is_empty() {
        return Err("prop.xml 里没有 <dataSource>，可能读错了文件".to_string());
    }
    let block = blocks
        .iter()
        .find(|b| {
            tag(b, "isBase")
                .map(|v| v.eq_ignore_ascii_case("true"))
                .unwrap_or(false)
        })
        .copied()
        .unwrap_or(blocks[0]);
    let url = tag(block, "databaseUrl")
        .ok_or_else(|| "prop.xml 的 dataSource 里没有 databaseUrl".to_string())?;
    Ok(PropDb {
        url,
        user: tag(block, "user").unwrap_or_default(),
        database_type: tag(block, "databaseType").unwrap_or_default(),
        password_encoded: tag(&xml, "isEncode")
            .map(|v| v.eq_ignore_ascii_case("true"))
            .unwrap_or(false),
        source: source.to_string(),
    })
}

fn split_data_sources(xml: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut rest = xml;
    while let Some(start) = rest.find("<dataSource>") {
        let after = &rest[start + "<dataSource>".len()..];
        let Some(end) = after.find("</dataSource>") else {
            break;
        };
        out.push(&after[..end]);
        rest = &after[end..];
    }
    out
}

fn tag(block: &str, name: &str) -> Option<String> {
    let open = format!("<{name}>");
    let close = format!("</{name}>");
    let start = block.find(&open)? + open.len();
    let end = block[start..].find(&close)? + start;
    let v = block[start..end].trim();
    if v.is_empty() {
        None
    } else {
        Some(v.to_string())
    }
}

fn read_prop(cfg: &AppConfig) -> Option<PropDb> {
    let home = crate::nc_home::resolve(cfg.nc_home.as_deref()).ok()?;
    let cands = [
        Path::new(&home.root)
            .join("ierp")
            .join("bin")
            .join("prop.xml"),
        Path::new(&home.root).join("bin").join("prop.xml"),
    ];
    let p = cands.into_iter().find(|p| p.is_file())?;
    let bytes = std::fs::read(&p).ok()?;
    parse_prop(&bytes, &p.display().to_string()).ok()
}

// ───────────────────────── 桥 ─────────────────────────

fn resource_dirs(app: &AppHandle) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Ok(dir) = app.path().resource_dir() {
        dirs.push(dir.join("ncdb"));
    }
    dirs.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/ncdb"));
    dirs
}

/// 找不到 JVM 运行时时给的出路。三条都写清，因为用户手上有的东西不一样：
/// 装了 NC 的配目录、没装的下组件、不想装 Java 的换引擎。
pub(crate) const NO_JVM_HINT: &str = "JVM 桥需要 Java 运行时与 Oracle 驱动：\
     装了 NC 的话到「设置 → 开发 → NC 环境」配一下安装目录；\
     没装 NC 就到「设置 → 组件」下载「数据库 JVM 组件」；\
     也可以把这条连接的引擎改成「纯 Rust 驱动」（不需要 Java）";

/// 这台机器能不能起 JVM 桥：有 java 与 ojdbc 就算能（几个 stat，不启动进程）。
pub(crate) fn jvm_ready(state: &AppState, cfg: &AppConfig) -> bool {
    let home = crate::nc_home::resolve(cfg.nc_home.as_deref()).ok();
    crate::jvm_runtime::find(&state.config_dir, home.as_ref()).is_some()
}

/// 桥的环境：自带 ncdb.jar + 一套 Java 运行时 + Oracle 驱动。
///
/// 运行时**不再强制来自 NC home**：按 `jvm_runtime` 的顺序找（NC → `ncdb` 组件 →
/// 系统 Java）。只用数据库、机器上没装 NC 的用户靠下载组件也能用 JVM 桥。
pub(super) fn bridge_env(
    app: &AppHandle,
    state: &AppState,
    cfg: &AppConfig,
) -> Result<db_bridge::BridgeEnv, String> {
    let (jar, _) = db_bridge::find_jar(&resource_dirs(app))
        .ok_or_else(|| "找不到内置的 ncdb.jar，安装包可能不完整".to_string())?;
    let home = crate::nc_home::resolve(cfg.nc_home.as_deref()).ok();
    let rt = crate::jvm_runtime::find(&state.config_dir, home.as_ref())
        .ok_or_else(|| code_label("need-jvm", NO_JVM_HINT))?;
    // 解 prop.xml 口令要 NC 的类：只在真有 NC home 时挂上，缺了不影响手动连接
    let extra = home
        .as_ref()
        .map(|h| db_bridge::nc_decrypt_jars(Path::new(&h.root)))
        .unwrap_or_default();
    let cfg_dir = state.config_dir.join("db");
    std::fs::create_dir_all(&cfg_dir).map_err(|e| format!("建目录失败 {cfg_dir:?}: {e}"))?;
    Ok(db_bridge::env(rt.java, jar, rt.driver, extra, cfg_dir))
}

/// 取（没有就建）某个连接的引擎句柄。`key` 是连接 id，同时用作桥里的会话名；
/// `__probe` / `__test` 给列数据源、测试连接用。
///
/// `engine` 由连接配置决定（见 `DbConnConfig::engine`）。两条路的资源代价完全不同：
/// - JVM 桥：同一套 java + classpath 下的所有连接共用**一个** JVM（见 [`shared_bridge`]），
///   每条连接只是里面一条会话——这是内存从「每连接 50~70MB」降到「底价 + 每会话几 MB」的关键。
/// - 纯 Rust：一条连接一个驱动会话，不碰 NC 的 jar，所以也不需要 `bridge_env`。
pub(crate) fn bridge_for(
    app: &AppHandle,
    state: &AppState,
    cfg: &AppConfig,
    key: &str,
    engine: EngineKind,
    policy_id: &str,
) -> Result<Arc<EngineHandle>, String> {
    let policy = state
        .db_policies
        .lock()
        .map_err(|_| "数据库只读状态异常")?
        .entry(policy_id.to_string())
        .or_insert_with(|| Arc::new(std::sync::RwLock::new(false)))
        .clone();
    // Registration holds the same read lock as execution, so a toggle cannot miss a new handle.
    let _registration = policy.read().map_err(|_| "数据库只读状态异常")?;
    // 要 JVM 桥、但这台机器既没 NC home 也没 `ncdb` 组件、系统也没 Java 时，降级到
    // 纯 Rust：直接报错会让「本来能连的库」整条打不开，而降级只少 REF CURSOR 一项。
    // 真正**必须**走 JVM 的路径（`exec_via_java` 兜底、prop.xml 解口令）会自己先检查，
    // 不会走到这里 —— 它们的错误信息比「静默换成 Rust 再失败」有用得多。
    let engine = if engine == EngineKind::Java && !jvm_ready(state, cfg) {
        log::warn!("本机没有可用的 JVM 运行时与 Oracle 驱动，这条连接改用纯 Rust 驱动");
        EngineKind::Rust
    } else {
        engine
    };
    // 启动脚本随配置走：每次取句柄都重设一遍，用户改了「初始化 SQL」再重连即生效。
    // 放在这里而不是 `db_connect`：槽（`id#N`）与 JVM 兜底会话也要跑同一份脚本，
    // 它们是**独立的新会话**，不跑就等于「开个新标签，会话级设置全丢」。
    let init_sql = find_conn(cfg, policy_id)
        .map(|c| c.init_sql)
        .unwrap_or_default();
    if engine == EngineKind::Rust {
        // 纯 Rust 引擎连 config_dir 都不用建：它不读 NC 的任何文件
        let old = {
            let mut map = state
                .db
                .lock()
                .map_err(|_| "数据库桥状态异常".to_string())?;
            if let Some(existing) = map.get(key) {
                if existing.kind() == EngineKind::Rust {
                    existing.set_init_sql(&init_sql);
                    return Ok(existing.clone());
                }
            }
            map.remove(key)
        };
        if let Some(old) = old {
            old.shutdown();
        }
        let handle = Arc::new(EngineHandle::rust().with_policy(policy.clone()));
        handle.set_init_sql(&init_sql);
        state
            .db
            .lock()
            .map_err(|_| "数据库桥状态异常".to_string())?
            .insert(key.to_string(), handle.clone());
        return Ok(handle);
    }

    let env = bridge_env(app, state, cfg)?;
    let old = {
        let mut map = state
            .db
            .lock()
            .map_err(|_| "数据库桥状态异常".to_string())?;
        if let Some(existing) = map.get(key) {
            // java 路径与 classpath 都没变 = 还是同一套驱动，可以直接复用。
            // 引擎种类也要对上：同一个连接被改过引擎时，旧句柄不能拿来用。
            if existing.kind() == EngineKind::Java && existing.matches_env(&env) {
                existing.set_init_sql(&init_sql);
                return Ok(existing.clone());
            }
        }
        // 换了 NC home、补装了驱动、或换了引擎：旧的会话要断掉再重建（锁外做，别持锁做 IO）
        map.remove(key)
    };
    if let Some(old) = old {
        old.shutdown();
    }
    let bridge = shared_bridge(state, &env)?;
    let handle = Arc::new(EngineHandle::java(bridge, key).with_policy(policy.clone()));
    handle.set_init_sql(&init_sql);
    state
        .db
        .lock()
        .map_err(|_| "数据库桥状态异常".to_string())?
        .insert(key.to_string(), handle.clone());
    Ok(handle)
}

/// 取（没有就起）共享的桥进程。同一套 java + classpath 只会有一个 JVM。
fn shared_bridge(
    state: &AppState,
    env: &db_bridge::BridgeEnv,
) -> Result<Arc<db_bridge::Bridge>, String> {
    let sig = format!(
        "{}|{}",
        env.java.display(),
        env.jars
            .iter()
            .map(|p| p.display().to_string())
            .collect::<Vec<_>>()
            .join(";")
    );
    let mut pool = state
        .db_procs
        .lock()
        .map_err(|_| "数据库进程池状态异常".to_string())?;
    if let Some(alive) = pool.get(&sig).and_then(|w| w.upgrade()) {
        return Ok(alive);
    }
    let bridge = Arc::new(db_bridge::Bridge::new(env.clone()));
    pool.insert(sig, Arc::downgrade(&bridge));
    Ok(bridge)
}

/// 已经存在的引擎句柄（不新建）：没连过的连接上做元数据操作要报「先连接」，而不是偷偷起进程。
pub(crate) fn existing_bridge(state: &AppState, key: &str) -> Result<Arc<EngineHandle>, String> {
    let map = state
        .db
        .lock()
        .map_err(|_| "数据库桥状态异常".to_string())?;
    map.get(key)
        .cloned()
        .ok_or_else(|| code_label("not-connected", "这个连接还没连上"))
}

/// 关掉并移除某个句柄（断开、删除连接时用）。
pub(crate) fn drop_bridge(state: &AppState, key: &str) {
    let b = state.db.lock().ok().and_then(|mut m| m.remove(key));
    if let Some(b) = b {
        b.shutdown();
    }
}

/// 关掉一条连接的**全部**会话：primary、每个 SQL 槽（`id#N`）以及 JVM 兜底（`id#java`）。
///
/// `drop_bridge(&id)` 只删主键，槽与兜底句柄会活到进程退出：槽里未提交的写入一直挂着
/// 行锁，而用户已经认为「删了连接就等于断开了」。删连接与断开连接必须共用这一条路径。
pub(crate) fn drop_all_sessions(state: &AppState, id: &str) {
    let prefix = format!("{id}#");
    let keys: Vec<String> = match state.db.lock() {
        Ok(m) => m
            .keys()
            .filter(|k| k.as_str() == id || k.starts_with(&prefix))
            .cloned()
            .collect(),
        Err(_) => Vec::new(),
    };
    for key in keys {
        drop_bridge(state, &key);
    }
}

/// 一次性任务的临时会话序号：导出与按值反查各用各的前缀，但序号共用一个池，
/// 避免两次操作（甚至两个入口同时点）撞上同一个会话名。
static TEMP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// 开一条临时会话跑「读全就断」的一次性任务（导出、按值反查）。
///
/// 自动提交、只读语义由调用方保证（只发 SELECT）。`None` = 拿不到可直接连接的条件
/// （没连上 / 手动连接的口令没记住），调用方决定是报错还是降级复用现有句柄。
/// 用完必须 `disconnect` + [`drop_bridge`]，否则服务端会话会一直挂着。
pub(crate) async fn open_temp_session(
    app: &AppHandle,
    state: &AppState,
    cfg: &AppConfig,
    conn: &DbConnConfig,
    engine: EngineKind,
    kind: &str,
) -> Option<(String, Arc<EngineHandle>)> {
    // 读操作不需要事务：自动提交，跑完断开也不留未提交状态
    open_temp_session_tx(app, state, cfg, conn, engine, kind, true).await
}

/// 同 [`open_temp_session`]，但允许关掉自动提交。
///
/// 🔴 写操作（表 → 表 搬运的**目标**会话）必须传 `auto_commit=false`：自动提交下
/// 每条 insert 落地就是一个事务，后端的 `commit` / `rollback` 全是空操作，「逐批提交」
/// 与「本批已回滚」都会变成假话；`replace` 的 `delete` 更是立刻落库，搬运中途失败
/// 就只剩一张空表。只有源表 / 元数据这种纯读会话才用默认的 true。
pub(crate) async fn open_temp_session_tx(
    app: &AppHandle,
    state: &AppState,
    cfg: &AppConfig,
    conn: &DbConnConfig,
    engine: EngineKind,
    kind: &str,
    auto_commit: bool,
) -> Option<(String, Arc<EngineHandle>)> {
    // 🔴 必须带上「运行期切过的 schema」：导出、按值反查、账号列表、关系图都是
    // 「在用户当前看到的那个库里跑」。直接拿配置里的 `default_schema` 会安静地
    // 读到另一个 schema 的同名表 —— 界面显示 B 的数据，文件里是 A 的。
    let runtime = conn_with_runtime_schema(state, conn);
    let (cmd, args) = connect_args(cfg, &runtime, None, auto_commit, engine).ok()?;
    let key = format!(
        "__{kind}:{}:{}",
        conn.id,
        TEMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    );
    let bridge = bridge_for(app, state, cfg, &key, engine, &conn.id).ok()?;
    match call(bridge.clone(), cmd, args, T_CONNECT).await {
        Ok(_) => Some((key, bridge)),
        Err(_) => {
            drop_bridge(state, &key);
            None
        }
    }
}

/// 调一次引擎，错误转成 `code|message`。
///
/// 阻塞调用本身在 [`EngineHandle::call_async`] 里做 `spawn_blocking` —— 这一层
/// 只是把 `BridgeError` 翻译成前端的错误码。别再在这里自己包一层
/// `spawn_blocking`：两个入口各写一遍，就又会回到「新入口漏写一次」的老问题。
pub(crate) async fn call(
    engine: Arc<EngineHandle>,
    cmd: &'static str,
    args: Vec<String>,
    timeout: Duration,
) -> Result<Value, String> {
    engine
        .call_async(cmd, args, timeout)
        .await
        .map_err(engine_error)
}

fn engine_error(e: db_bridge::BridgeError) -> String {
    match e.code.as_str() {
        // 只有 JVM 桥有「子进程没了」这件事；`timeout` 是语句没跑完，会话还在
        "spawn" => code_label("bridge", &e.message),
        "timeout" => code_label("timeout", &e.message),
        // `session-desync` 必须原样透传：它说的是「会话还在、这句的结果没确认」
        // （写入可能已经生效）。归成 `sql` 的话界面只会显示成一条普通执行失败，
        // 用户顺手再点一次写回就可能重复落库。前端据这个码给「请先到库里核对」。
        "session-lost" | "session-desync" | "probe-failed" | "need-password" | "auth"
        | "unreachable" | "cursor-closed" | "cursor-limit" | "cancelled" => {
            code_label(&e.code, &e.message)
        }
        "sql" => map_sql_error(&e.message),
        code => code_label(code, &e.message),
    }
}

pub(super) async fn call_with_reconnect(
    state: &AppState,
    id: &str,
    engine: Arc<EngineHandle>,
    cmd: &'static str,
    args: Vec<String>,
    timeout: Duration,
    password: Option<String>,
) -> Result<Value, String> {
    let cfg = state.config.read().await.clone();
    // 重连后要回到用户手动切过的 schema（新会话不会继承上一条会话的 alter session）
    let conn = conn_with_runtime_schema(state, &find_conn(&cfg, id)?);
    tauri::async_runtime::spawn_blocking(move || {
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        engine.call_guarded(cmd, &refs, timeout, |auto_commit| {
            // A deliberate reconnect adopts the saved setting. Transparent retries preserve the session's mode.
            let auto_commit = if matches!(cmd, "reconnect" | "reconnectConfigured") {
                conn.auto_commit
            } else {
                auto_commit
            };
            connect_args(&cfg, &conn, password.as_deref(), auto_commit, engine.kind())
                .map(Some)
                .map_err(|e| {
                    let (code, message) = e.split_once('|').unwrap_or(("sql", &e));
                    db_bridge::BridgeError::new(code, message)
                })
        })
    })
    .await
    .map_err(|e| format!("调用数据库桥失败：{e}"))?
    .map_err(engine_error)
}

/// 生产库硬拦：无 WHERE 的 `UPDATE` / `DELETE` 一律拒绝。
///
/// 🔴 所有执行路径都必须过这里（`db_exec` / `db_exec_result` 走 `exec_result`，
/// `db_exec_bound` 走自己的命令构造）。**别只在一个入口加**：结果网格的写回恰恰
/// 走的是 `db_exec_bound`，漏它就是漏掉最常用的那条路。
///
/// 口径见 [`crate::db_guard::guard_statement`]；这里只负责「这是不是生产库」和
/// 「要不要拒」。`DROP` / `TRUNCATE` 不拒（advisory），否则会变成点确认训练。
pub(crate) async fn guard_prod_write(
    state: &Arc<AppState>,
    id: &str,
    sql: &str,
) -> Result<(), String> {
    let Some(hit) = crate::db_guard::guard_statement(sql) else {
        return Ok(());
    };
    if !crate::db_guard::must_block_on_prod(&hit) {
        return Ok(());
    }
    let env = state
        .config
        .read()
        .await
        .db_conns
        .iter()
        .find(|c| c.id == id)
        .map(|c| c.env.clone())
        .unwrap_or_default();
    if env == "prod" {
        return Err(code_label(
            "danger",
            &format!(
                "生产库拦截：这条 {} 没有 WHERE，会对整张表 {} 生效。确需清空请先在测试库验证、再由 DBA 执行；或改成带条件的语句",
                hit.verb, hit.table
            ),
        ));
    }
    log::warn!(
        target: "db_guard",
        "非生产库执行整表 {}：{}（连接 {id}）",
        hit.verb,
        hit.table
    );
    Ok(())
}

pub(crate) fn code_label(code: &str, message: &str) -> String {
    format!("{code}|{message}")
}

/// 「需要 NC home」的结构化错误码。
///
/// 数据库工具里真需要 NC 安装目录的只有两类功能：JVM 桥（java、Oracle 驱动、
/// prop.xml 解密 jar 全部来自 NC 安装包）与 prop.xml 口令解密。**纯 Rust 引擎
/// 不碰 NC 任何文件**。发码而不是发裸文案：前端据此显示引导（换引擎 / 去设置
/// 配置），不靠字符串匹配错误文本。
pub(crate) fn need_nc_home(why: &str) -> String {
    code_label("need-nc-home", why)
}

/// 桥的 SQL 错误翻译成前端好用的码：认证失败要弹输口令框，网络不通单独提示。
pub(crate) fn map_sql_error(message: &str) -> String {
    let m = message.to_lowercase();
    if m.contains("ora-01017")
        || m.starts_with("ora 1017：")
        || m.contains("invalid username/password")
        || m.contains("登录被拒")
    {
        return code_label("auth", message);
    }
    if m.contains("ora-12541")
        || m.contains("ora-12514")
        || m.contains("ora-12505")
        || m.contains("no listener")
        || m.contains("io 错误")
        || m.contains("io error")
    {
        return code_label("unreachable", message);
    }
    code_label("sql", message)
}

pub(crate) fn find_conn(cfg: &AppConfig, id: &str) -> Result<DbConnConfig, String> {
    cfg.db_conns
        .iter()
        .find(|c| c.id == id)
        .cloned()
        .ok_or_else(|| "这个连接已经不存在（可能刚被删除）".to_string())
}

/// 手动来源的口令：本次输入优先，否则解存着的那份；都没有就要求输入。
pub(crate) fn resolve_password(conn: &DbConnConfig, typed: Option<&str>) -> Result<String, String> {
    if let Some(t) = typed.filter(|t| !t.is_empty()) {
        return Ok(t.to_string());
    }
    let Some(enc) = conn.password_dpapi.as_deref() else {
        return Err(code_label("need-password", "还没输入这个连接的口令"));
    };
    svn_cred::secret::open(enc).map_err(|e| {
        code_label(
            "need-password",
            &format!("存着的口令解不开（换机器/换用户会这样）：{e}"),
        )
    })
}

pub(crate) fn protect(password: &str) -> Result<String, String> {
    svn_cred::secret::seal(password)
}

/// 「这次输入的口令 + 记住」→ 配置里的密文，**存不下也不让整个操作失败**。
///
/// 返回 `(字段更新, 警告)`：`None` = 不动原来那份；`Some(None)` = 清掉；
/// `Some(Some(密文))` = 换成新的。
///
/// 新口令存不下时选择**清掉旧的**：旧密文对应的是旧口令，留着只会让下次连接认证失败，
/// 而「没有存口令」至少能让界面提示用户重输。
pub(crate) fn seal_remembered(
    typed: Option<&str>,
    remember: bool,
) -> (Option<Option<String>>, Option<String>) {
    seal_with(typed, remember, protect)
}

fn seal_with(
    typed: Option<&str>,
    remember: bool,
    seal: impl FnOnce(&str) -> Result<String, String>,
) -> (Option<Option<String>>, Option<String>) {
    match typed.filter(|p| !p.is_empty()) {
        Some(p) if remember => match seal(p) {
            Ok(enc) => (Some(Some(enc)), None),
            Err(e) => {
                log::warn!("口令没能存到本机（不影响本次使用）：{e}");
                (
                    Some(None),
                    Some(format!("本机没存下口令（{e}），下次连接要重新输入")),
                )
            }
        },
        Some(_) => (Some(None), None),
        None => (None, None),
    }
}

/// 这次建会话该用的连接配置：**运行期手动切过的 schema 优先**于配置里的初始值。
///
/// 为什么需要：切 schema 是 `alter session`，只作用于那一条会话。新申请的会话槽 / JVM
/// 兜底会话 / 断线重连 / 临时会话都是「新会话」，不套用这个覆盖就会悄悄回到配置值——
/// 而左栏表树（primary）已经是新 schema 了，界面自相矛盾。
///
/// 表里**有键就是权威**（包括空串 = 用户明确切回登录账号）：不能用「空串当没设过」，
/// 否则配置里写了 `AIER633` 时，用户切回登录账号后新开标签又跳回 `AIER633`。
pub(crate) fn conn_with_runtime_schema(state: &AppState, conn: &DbConnConfig) -> DbConnConfig {
    let runtime = state
        .db_schemas
        .lock()
        .ok()
        .and_then(|m| m.get(&conn.id).cloned());
    apply_runtime_schema(conn, runtime.as_deref())
}

/// 把「运行期手动切过的 schema」套到连接配置上。
///
/// 为什么单独抽出来：`setSchema` 切到另一个 schema 之后，**新开的结果槽 / JVM 兜底会话 /
/// 断线自动重连**都必须用这个值建会话，而不是配置文件里的初始值——否则新会话的
/// `current_schema` 会悄悄退回初始值，对象树、结构页、导入导出全部指向另一个方案，
/// 就是用户看到的「schema 漂移」。
///
/// ⚠️ **空串是有效值**（= 用户明确切回登录账号的默认 schema），不能用
/// `!s.is_empty()` 过滤掉；只有 `None`（从没切过）才保留配置值。
pub(crate) fn apply_runtime_schema(conn: &DbConnConfig, runtime: Option<&str>) -> DbConnConfig {
    let mut c = conn.clone();
    if let Some(s) = runtime {
        c.default_schema = s.to_string();
    }
    c
}

/// 连接参数：prop 来源 + JVM 桥走 `connectProp`（口令在 JVM 里现解），
/// 其余一律走 `connect`（Rust 引擎拿不到 NC 的 Java 类，口令必须先由
/// [`prop_password_ready`] 解好存进 DPAPI）。
///
/// **最后一个参数永远是默认 schema**（空串 = 不切）：连上之后要立刻
/// `alter session set current_schema`，所以它跟着连接参数走而不是事后单独发一条命令——
/// 这样初始连接、申请会话槽、断线重连、JVM 兜底会话四条路都自动带上，没有一处会漏。
pub(crate) fn connect_args(
    cfg: &AppConfig,
    conn: &DbConnConfig,
    password: Option<&str>,
    auto_commit: bool,
    engine: EngineKind,
) -> Result<(&'static str, Vec<String>), String> {
    let auto = auto_commit.to_string();
    let schema = crate::db_conns::normalize_schema(&conn.default_schema);
    if conn.source == "prop" && engine == EngineKind::Java {
        let home = crate::nc_home::resolve(cfg.nc_home.as_deref()).map_err(|_| {
            need_nc_home(
                "prop.xml 数据源的口令由 NC 自带的 PropXMLReader 解密，需要 NC 安装目录。\
                 请到设置 → 开发 →「NC 环境」页配置；或把这个连接改成手动来源、用纯 Rust 驱动直连",
            )
        })?;
        let ds = conn
            .prop_ds
            .clone()
            .ok_or_else(|| "这个连接缺数据源名".to_string())?;
        return Ok(("connectProp", vec![home.root, ds, auto, schema]));
    }
    let pass = resolve_password(conn, password)?;
    // 第 6 项是「关掉纯 Rust 驱动的语句缓存」。加在**最后**、且不分引擎：位置参数
    // 只增不改，JVM 桥按位置只读前 5 项（`NcDbBridge.dispatch` 里 `a.size() > 4`），
    // 多这一项它不看。不分引擎是为了覆盖「配置写 JVM 桥但本机没有 Java → 实际降级成
    // 纯 Rust」那条路：按配置的引擎决定要不要带，降级之后这个开关就悄悄失效了。
    let mut args = vec![conn.url.clone(), conn.user.clone(), pass, auto, schema];
    args.push(conn.no_stmt_cache.to_string());
    Ok(("connect", args))
}

/// 让 `conn` 具备一个能用的口令，供非 JVM 引擎使用。
///
/// prop 来源的连接原本不存口令（每次由 JVM 现解）。纯 Rust 驱动没有 classpath 解不了，
/// 所以这里做一次「解一次、存起来」：JVM 桥按 prop.xml 解出明文口令 → DPAPI 加密写入配置，
/// 之后这条连接就等同普通手动连接。代价是 prop 的口令从此在本机落了一份 DPAPI 密文
/// （和手动连接同一套保护，换机器/换用户解不开）。
///
/// 只在**这个连接真的要用 Rust 引擎**时才调；JVM 桥的连接保持「口令不落盘」的老行为。
pub(crate) async fn prop_password_ready(
    app: &AppHandle,
    st: &Arc<AppState>,
    cfg: &AppConfig,
    conn: &mut DbConnConfig,
    typed: Option<&str>,
    probe: &str,
) -> Result<(), String> {
    // 本次手输的口令优先（用户可能在表单里覆盖了 prop.xml 里的）
    if let Some(p) = typed.filter(|p| !p.is_empty()) {
        // 存不下也照常往下走：本次连接用明文，只是下次还得再解一遍
        conn.password_dpapi = protect(p).ok();
        return Ok(());
    }
    if resolve_password(conn, None).is_ok() {
        return Ok(());
    }
    let ds = conn
        .prop_ds
        .clone()
        .ok_or_else(|| "这个连接缺数据源名".to_string())?;
    let home = crate::nc_home::resolve(cfg.nc_home.as_deref()).map_err(|_| {
        need_nc_home(
            "prop.xml 数据源的口令由 NC 自带的 PropXMLReader 解密，需要 NC 安装目录。\
             请到设置 → 开发 →「NC 环境」页配置；或把这个连接改成手动来源、用纯 Rust 驱动直连",
        )
    })?;
    let b = bridge_for(app, st, cfg, probe, EngineKind::Java, probe)?;
    let v = call(b, "propCred", vec![home.root, ds], T_CONNECT).await?;
    let pwd = v.get("password").and_then(Value::as_str).unwrap_or("");
    if pwd.is_empty() {
        return Err(code_label(
            "need-password",
            "prop.xml 里这个数据源没写口令，请在连接里手动输入一次",
        ));
    }
    // url / user 也以 prop.xml 为准：连接可能是手改过的，口令却对不上
    if let Some(u) = v
        .get("url")
        .and_then(Value::as_str)
        .filter(|u| !u.is_empty())
    {
        conn.url = u.to_string();
    }
    if let Some(u) = v
        .get("user")
        .and_then(Value::as_str)
        .filter(|u| !u.is_empty())
    {
        conn.user = u.to_string();
    }
    // 存不下（例如 macOS 上用户拒绝了钥匙串）不影响本次连接，下次再解一遍
    conn.password_dpapi = protect(pwd).ok();

    // 落盘：下次连这个连接不用再叫 JVM。写失败不算致命（只是下次再解一遍）
    let id = conn.id.clone();
    let url = conn.url.clone();
    let user = conn.user.clone();
    let enc = conn.password_dpapi.clone();
    let _ = st
        .update_config(move |c| {
            if let Some(x) = c.db_conns.iter_mut().find(|x| x.id == id) {
                x.url = url;
                x.user = user;
                x.password_dpapi = enc;
            }
            Ok(())
        })
        .await;
    Ok(())
}

// ───────────────────────── 连接 / 执行 / 事务 ─────────────────────────

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbConnectResult {
    pub id: String,
    pub url: String,
    pub user: String,
    pub product: String,
    pub version: String,
    pub schema: String,
    pub schema_warning: Option<String>,
    pub auto_commit: bool,
    /// **实际**在用的引擎（配置写 JVM 桥但本机没有运行时，这里会是 `rust`）。
    pub engine: String,
    /// 被降级时的原因，界面直接显示；没降级为 `None`。
    pub engine_note: Option<String>,
    /// 首个 SQL 会话与主会话并行登录，避免首次查询串行承担两次握手。
    pub prepared_slot: Option<String>,
    /// 启动脚本第一条失败的原因（`None` = 没配脚本或全部成功）。
    ///
    /// **连接本身仍然算成功**：能连上就是能用，为一段初始化 SQL 把会话判成失败会让
    /// 用户连库都进不去。界面把它显示成一条警告。
    pub init_error: Option<String>,
}

/// 连库。手动来源 `password` 为空时用存过的；`remember` 为真时把这次输入的口令存起来。
#[tauri::command]
pub async fn db_connect(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    password: Option<String>,
    remember: Option<bool>,
    prepare_sql: Option<bool>,
) -> Result<DbConnectResult, String> {
    let st = state.inner().clone();
    let cfg = st.config.read().await.clone();
    let mut conn = find_conn(&cfg, &id)?;
    let engine = EngineKind::parse(&conn.engine);
    // prop 来源要用 Rust 驱动：先把口令解出来落盘（JVM 桥那边是每次现解，不必存）
    if engine != EngineKind::Java && conn.source == "prop" {
        prop_password_ready(&app, &st, &cfg, &mut conn, password.as_deref(), PROBE_CONF).await?;
    }
    let (cmd, args) = connect_args(&cfg, &conn, password.as_deref(), conn.auto_commit, engine)?;
    let bridge = bridge_for(&app, &st, &cfg, &id, engine, &id)?;
    // `bridge_for` 可能已经降级成 Rust，实际类型以句柄为准（不是上面那个 engine）
    let actual = bridge.kind();
    let engine_note = (engine == EngineKind::Java && actual == EngineKind::Rust).then(|| {
        "这台机器没有可用的 Java 运行时与 Oracle 驱动（也没有 NC 安装目录），\
         这条连接已改用「纯 Rust 驱动」；REF CURSOR 语句暂不支持。\
         想用 JVM 桥：到「设置 → 组件」下载「数据库 JVM 组件」"
            .to_string()
    });
    let prepare = async {
        if prepare_sql.unwrap_or(false) && live_slots(&st, &id).is_empty() {
            acquire_sql_slot(&app, &st, &id, password.as_deref())
                .await
                .ok()
        } else {
            None
        }
    };
    let (out, prepared) = tokio::join!(call(bridge, cmd, args, T_CONNECT), prepare);
    let out = match out {
        Ok(value) => value,
        Err(error) => {
            // 只有两条会话都属于成功连接时才交给界面，不能遗留失败连接的预热槽。
            if let Some(slot) = prepared {
                if let Ok(key) = slot_key(&id, Some(&slot.slot)) {
                    drop_bridge(&st, &key);
                    forget_slot(&key);
                }
            }
            return Err(error);
        }
    };

    // 连上之后才落盘口令：存不下只是失去「记住」，不能把已经连好的会话判成失败
    let (enc, warn) = seal_remembered(password.as_deref(), remember.unwrap_or(true));
    if let Some(w) = warn {
        log::warn!("{w}");
    }
    let _ = st
        .update_config(|c| {
            c.db_active = Some(id.clone());
            if let Some(e) = enc {
                if let Some(x) = c.db_conns.iter_mut().find(|x| x.id == id) {
                    x.password_dpapi = e;
                }
            }
            Ok(())
        })
        .await;

    let s = |k: &str| out.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    Ok(DbConnectResult {
        id,
        url: s("url"),
        user: s("user"),
        product: s("product"),
        version: s("version"),
        schema: s("schema"),
        schema_warning: out
            .get("schemaWarning")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        auto_commit: out
            .get("autoCommit")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        engine: actual.as_str().to_string(),
        engine_note,
        prepared_slot: prepared.map(|slot| slot.slot),
        init_error: out
            .get("initError")
            .and_then(Value::as_str)
            .map(str::to_string),
    })
}

/// 会话槽：给一条已经连上的连接再开一条独立会话（A0）。
///
/// 为什么需要：一个句柄底下只有一条数据库会话，长查询在执行时占着它，同一连接上的
/// 其它标签只能排队。开一条额外会话后，标签 A 跑 30 秒的查询，标签 B 照用。
///
/// 分工（与方案文档 13.4 一致）：
/// - **primary**（连接 id 本身）继续服务元数据、表页、事务条；
/// - 槽只给 SQL 标签用，**各自独立事务**；
/// - 每连接最多 [`MAX_SLOTS`] 个，空闲 [`SLOT_IDLE`] 回收。
#[tauri::command]
pub async fn db_slot_acquire(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
) -> Result<SlotOut, String> {
    acquire_sql_slot(&app, state.inner(), &id, None).await
}

async fn acquire_sql_slot(
    app: &AppHandle,
    st: &Arc<AppState>,
    id: &str,
    password: Option<&str>,
) -> Result<SlotOut, String> {
    let cfg = st.config.read().await.clone();
    let conn = find_conn(&cfg, id)?;
    // 槽是「再加一条会话」，不是「从零连库」：primary 都没连上就没什么可加的
    existing_bridge(st, id)
        .map_err(|_| code_label("not-connected", "先连上这个库，再开独立会话"))?;
    sweep_idle_slots(st, id).await;
    let used = live_slots(st, id);
    if used.len() >= MAX_SLOTS {
        return Err(code_label(
            "slots-full",
            &format!(
                "这条连接最多同时开 {MAX_SLOTS} 个独立会话（现在 {}/{MAX_SLOTS}）。\
                 关掉几个跑完的 SQL 标签再试",
                used.len()
            ),
        ));
    }
    // 已回收的标签仍可能带着旧编号，不能把它的下一条 SQL 发到别人的新会话。
    static NEXT_SLOT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let slot = NEXT_SLOT
        .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        .to_string();
    let key = slot_key(id, Some(&slot))?;
    let engine = EngineKind::parse(&conn.engine);
    // 新槽必须继承用户手动切过的 schema（`alter session` 不会跨会话继承）
    let (cmd, args) = connect_args(
        &cfg,
        &conn_with_runtime_schema(st, &conn),
        password,
        conn.auto_commit,
        engine,
    )?;
    let handle = bridge_for(app, st, &cfg, &key, engine, id)?;
    match call(handle, cmd, args, T_CONNECT).await {
        Ok(_) => {
            touch_slot(&key);
            Ok(SlotOut { slot })
        }
        Err(e) => {
            // 连不上就把半成品收掉，否则下次申请会以为这条槽还在用
            drop_bridge(st, &key);
            forget_slot(&key);
            Err(e)
        }
    }
}

/// 释放一条槽（关 SQL 标签时调）。断开连接时后端会连 primary 一起收掉。
#[tauri::command]
pub async fn db_slot_release(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    slot: String,
) -> Result<(), String> {
    let key = slot_key(&id, Some(&slot))?;
    drop_bridge(&state, &key);
    // 槽上的 JVM 桥兜底会话也不能留（否则服务端会多出一条没人管的会话）
    drop_bridge(&state, &java_key(&key));
    forget_slot(&key);
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SlotOut {
    pub slot: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineCaps {
    /// `java` / `rust`。
    pub engine: String,
    /// 给人看的名字。
    pub label: String,
    /// 已经连上了（此时能力来自真实句柄，而不是按配置猜的）。
    pub connected: bool,
    pub cancel: bool,
    pub refcursor: bool,
    pub prop_decrypt: bool,
    pub multi_session: bool,
    /// 能列会话与锁（权限不够由返回的 `granted` 表达，不是能力位）。
    pub sessions: bool,
    /// 能回实际执行统计（执行前后读 `v$mystat` 取差值；读不到时响应里 `stats` 为 null）。
    pub stats: bool,
}

/// 这个连接用哪个引擎、那个引擎能做什么。界面上「停止」按钮可用性、引擎选择器的灰项
/// 都按它来——不要在前端硬编码「rust 不能停」，那会和后端的实现改动脱节。
#[tauri::command]
pub async fn db_caps(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
) -> Result<EngineCaps, String> {
    let cfg = state.config.read().await.clone();
    let conn = find_conn(&cfg, &id)?;
    // 连上以后以真实句柄为准：配置文件里写的是「想用哪个」，句柄才是「实际在跑哪个」
    if let Ok(h) = existing_bridge(&state, &id) {
        let kind = h.kind();
        let c = h.caps();
        return Ok(EngineCaps {
            engine: kind.as_str().to_string(),
            label: kind.label().to_string(),
            connected: true,
            cancel: c.cancel,
            refcursor: c.refcursor,
            prop_decrypt: c.prop_decrypt,
            multi_session: c.multi_session,
            sessions: c.sessions,
            stats: c.stats,
        });
    }
    let kind = EngineKind::parse(&conn.engine);
    let c = crate::db_engine::Caps::of(kind);
    Ok(EngineCaps {
        engine: kind.as_str().to_string(),
        label: kind.label().to_string(),
        connected: false,
        cancel: c.cancel,
        refcursor: c.refcursor,
        prop_decrypt: c.prop_decrypt,
        multi_session: c.multi_session,
        sessions: c.sessions,
        stats: c.stats,
    })
}

/// 取消这个连接上正在执行的语句。
///
/// 与其它命令的关键差别：它**不等调用锁**——正在跑的那条查询占着这条会话，
/// 取消要是排在它后面就毫无意义。两个引擎各走各的路：
/// - JVM 桥：桥侧在独立线程上收这条命令并调 `Statement.cancel()`，
///   被取消的查询会带着 ORA-01013 从原来那个请求上返回；
/// - 纯 Rust：`RustEngine::cancel()` 只置驱动里的 `BreakHandle` 标志（不拿会话锁），
///   持锁线程在下一个 100ms 切片上读到标志、发 INTERRUPT 标记后 `reset()`。
///
/// 两条路都表现为「原来那个请求返回一次错误」，前端照常显示为一次失败的执行。
#[tauri::command]
pub async fn db_cancel(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    slot: Option<String>,
) -> Result<(), String> {
    let engine = slot_bridge(&state, &id, slot.as_deref())?;
    tauri::async_runtime::spawn_blocking(move || engine.cancel())
        .await
        .map_err(|e| format!("发送取消失败：{e}"))?
        .map_err(|e| code_label("bridge", &e.message))
}

/// 断开（未提交的改动由桥回滚——界面已经先问过用户）。
///
/// **连同上开的独立会话一起断**：槽是这条连接的一部分，留着它们等于在服务端占着
/// 几条没人管的会话（用户以为已经断开了）。P0 的 JVM 桥兜底会话（`#java`）同理。
#[tauri::command]
pub async fn db_disconnect(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
) -> Result<(), String> {
    let slots = live_slots(&state, &id);
    for n in slots {
        let key = slot_key(&id, Some(&n))?;
        drop_bridge(&state, &key);
        drop_bridge(&state, &java_key(&key));
        forget_slot(&key);
    }
    drop_bridge(&state, &java_key(&id));
    // 断开就是把「临时切过的 schema」忘掉：下次连上按配置里的初始值来
    if let Ok(mut m) = state.db_schemas.lock() {
        m.remove(&id);
    }
    let Ok(b) = existing_bridge(&state, &id) else {
        return Ok(());
    };
    let _ = call(b, "disconnect", vec![], Duration::from_secs(10)).await;
    drop_bridge(&state, &id);
    Ok(())
}

/// 执行一条语句（查询 / DML / DDL / PL/SQL 块都行）。返回桥的原样 JSON：
/// `{kind:"rows",columns,rows,rowCount,hasMore,ms,stats,output,tx}` 或 `{kind:"update",…}`。
///
/// `slot` 为空 = 走 primary（老行为）；前端给 SQL 标签申请槽之后，同一个标签的
/// 执行 / 加载更多 / 取消 / 提交都带同一个槽名，各自的游标与事务互不干扰。
///
/// **P0 能力路由**：纯 Rust 引擎遇到 REF CURSOR 形态（`open :1 for …`，或打开游标却不
/// `return_result`）时，不在这里报错，而是把这条语句改到同一连接的 JVM 桥临时会话上执行。
/// 判定见 `db_engine::refcursor_need`，落点在 [`exec_via_java`]。
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn db_exec(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    sql: String,
    max_rows: Option<u32>,
    timeout_sec: Option<u32>,
    slot: Option<String>,
    collect_stats: Option<bool>,
) -> Result<Value, String> {
    exec_result(
        &app,
        &state,
        &id,
        &sql,
        max_rows,
        timeout_sec,
        slot.as_deref(),
        collect_stats,
        None,
    )
    .await
}

/// 同一 SQL 标签内的每个结果保留独立分页游标，事务仍属于原会话槽。
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn db_exec_result(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    sql: String,
    max_rows: Option<u32>,
    timeout_sec: Option<u32>,
    slot: Option<String>,
    collect_stats: Option<bool>,
    result_id: String,
) -> Result<Value, String> {
    validate_result_id(&result_id)?;
    exec_result(
        &app,
        &state,
        &id,
        &sql,
        max_rows,
        timeout_sec,
        slot.as_deref(),
        collect_stats,
        Some(&result_id),
    )
    .await
}

/// 分组执行里的一条语句：原文 + 它这次要占用的结果标识（游标按它命名）。
#[derive(serde::Deserialize)]
pub struct ScriptStmt {
    pub sql: String,
    #[serde(rename = "resultId")]
    pub result_id: String,
}

/// 一批语句一次走完（分组执行）。
///
/// 前端仍然逐条处理结果（游标、事务、历史、写回都在它那侧），这里只负责**别为每条
/// 语句各跑一趟桥**。省下的是两笔每条都要付的钱：
/// ① 一次 IPC 往返（约 0.3ms）；
/// ② 每条语句后面那次 `dbms_output.get_line`——**一次完整的数据库往返**（约 4ms）。
/// ①②加起来，实测同一台库从 5.15ms/条 降到 2.37ms/条（约 2.2 倍）。
///
/// 服务端不给整批兜底：语句失败以结果对象形式带回，由前端按策略决定停不停。
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn db_exec_script(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    stmts: Vec<ScriptStmt>,
    max_rows: Option<u32>,
    timeout_sec: Option<u32>,
    slot: Option<String>,
    on_error: Option<String>,
) -> Result<Value, AppError> {
    run_script_batch(
        state.inner(),
        &id,
        &stmts,
        max_rows,
        timeout_sec,
        slot.as_deref(),
        on_error,
    )
    .await
    .map_err(script_batch_error)
}

/// 批量的实体。错误仍是 `code|message` 字符串（`code_label` / `call_with_reconnect`
/// 整条链路都是字符串），只在命令边界翻一次结构。
///
/// 不在中间逐处 `.map_err`：那会把「哪一步失败」压成同一句话，反而更难排障。
async fn run_script_batch(
    state: &AppState,
    id: &str,
    stmts: &[ScriptStmt],
    max_rows: Option<u32>,
    timeout_sec: Option<u32>,
    slot: Option<&str>,
    on_error: Option<String>,
) -> Result<Value, String> {
    if stmts.is_empty() {
        return Ok(serde_json::json!({ "results": [], "outputs": [], "executed": 0 }));
    }
    for s in stmts {
        if s.sql.trim().is_empty() {
            return Err(code_label("sql", "SQL 是空的"));
        }
        validate_result_id(&s.result_id)?;
    }
    let b = slot_bridge(state, id, slot)?;
    // 把「批量处理不了」的语句切在批外。
    //
    // 两类：
    // - 生产库整表 DML：`guard_prod_write` 会拦，但拦在批里就等于整批失败，
    //   前面已经跑完的语句反而拿不到结果。切在它前面，那一条走单条路径，报错只落它头上。
    // - REF CURSOR 形态（纯 Rust 引擎要路由到 JVM 桥）：批量通道没有回退能力，
    //   同样切出来交给单条路径。
    //
    // 切出来的部分前端会当作「没预取到」，自己逐条跑——于是行为与今天完全一致。
    let prod = state
        .config
        .read()
        .await
        .db_conns
        .iter()
        .find(|c| c.id == id)
        .is_some_and(|c| c.env == "prod");
    let mut keep = stmts.len();
    for (i, s) in stmts.iter().enumerate() {
        let blocked = prod
            && crate::db_guard::guard_statement(&s.sql)
                .is_some_and(|hit| crate::db_guard::must_block_on_prod(&hit));
        let routed =
            b.kind() == EngineKind::Rust && crate::db_engine::refcursor_need(&s.sql).is_some();
        if blocked || routed {
            keep = i;
            break;
        }
    }
    if keep == 0 {
        // 第一条就得单跑：直接回空批，前端走常规单条路径
        return Ok(serde_json::json!({ "results": [], "outputs": [], "executed": 0 }));
    }
    let rows = max_rows.unwrap_or(500).clamp(1, 10_000);
    let timeout = timeout_sec.unwrap_or(30).clamp(1, 3600);
    let mut args = vec![
        rows.to_string(),
        timeout.to_string(),
        "false".to_string(),
        on_error.unwrap_or_else(|| "stop".to_string()),
    ];
    for s in &stmts[..keep] {
        args.push(s.sql.clone());
        args.push(s.result_id.clone());
    }
    // 整批的等待上限按「每条都要等满」算，否则十几条慢语句必然超时。
    // 上限 1 小时：再久就该去数据库那边看了，不该挂着一个永不返回的批量命令。
    let limit =
        Duration::from_secs((u64::from(timeout) + 30) * keep as u64).min(Duration::from_secs(3600));
    call_with_reconnect(state, id, b, "execScript", args, limit, None).await
}

/// 批量执行的错误 → 结构化错误。
///
/// `detail` 原样保留 `code|message`：前端 `parseDbError` / `dbExecPrefetch.codeOf`
/// 都按这个前缀判语义（`slot-gone` 要交回单条路径重试），改形等于破契约。
/// `class` 只回答一个问题——**这个错用户能不能自己解决**：
/// 语句写错/被生产库拦截算用户侧，会话与桥出问题算环境侧。
fn script_batch_error(detail: String) -> AppError {
    let class = match detail.split('|').next().unwrap_or_default() {
        "sql" => ErrorClass::Data,
        "danger" | "cancelled" => ErrorClass::Input,
        "timeout"
        | "busy"
        | "slot-gone"
        | "slots-full"
        | "session-lost"
        | "fallback-session-lost"
        | "need-password"
        | "auth"
        | "unreachable"
        | "bridge" => ErrorClass::Unavailable,
        _ => ErrorClass::Data,
    };
    AppError::new("db.scriptBatch", class, detail)
}

pub(super) fn validate_result_id(id: &str) -> Result<(), String> {
    if id.trim().is_empty() || id.len() > 128 {
        return Err(code_label(
            "sql",
            "结果标识必须是 1 到 128 字节的非空字符串",
        ));
    }
    Ok(())
}

fn exec_args(
    sql: &str,
    rows: u32,
    timeout: u32,
    collect_stats: bool,
    result_id: Option<&str>,
) -> Vec<String> {
    let mut args = vec![
        sql.to_string(),
        rows.to_string(),
        timeout.to_string(),
        collect_stats.to_string(),
    ];
    if let Some(id) = result_id {
        args.push(id.to_string());
    }
    args
}

#[allow(clippy::too_many_arguments)]
async fn exec_result(
    app: &AppHandle,
    state: &Arc<AppState>,
    id: &str,
    sql: &str,
    max_rows: Option<u32>,
    timeout_sec: Option<u32>,
    slot: Option<&str>,
    collect_stats: Option<bool>,
    result_id: Option<&str>,
) -> Result<Value, String> {
    if sql.trim().is_empty() {
        return Err(code_label("sql", "SQL 是空的"));
    }
    guard_prod_write(state, id, sql).await?;
    let b = slot_bridge(state, id, slot)?;
    let rows = max_rows.unwrap_or(500).clamp(1, 10_000);
    let timeout = timeout_sec.unwrap_or(30).clamp(1, 3600);
    let limit = Duration::from_secs(u64::from(timeout) + 30);
    if b.kind() == EngineKind::Rust {
        if let Some(need) = crate::db_engine::refcursor_need(sql) {
            return exec_via_java(JavaFallback {
                app,
                st: state,
                id,
                slot,
                sql,
                rows,
                timeout,
                collect_stats: collect_stats.unwrap_or(false),
                result_id,
                need,
            })
            .await;
        }
    }
    match call_with_reconnect(
        state,
        id,
        b.clone(),
        "exec",
        exec_args(
            sql,
            rows,
            timeout,
            collect_stats.unwrap_or(false),
            result_id,
        ),
        limit,
        None,
    )
    .await
    {
        Ok(v) => Ok(v),
        // 判定没覆盖到的形态（比如游标从包里返回、写法认不出）：按报错兜一层。
        // 兜底也失败时把两个原因都写出来——用户至少知道我们试过什么。
        Err(e) if b.kind() == EngineKind::Rust && e.contains("PLS-00707") => {
            exec_via_java(JavaFallback {
                app,
                st: state,
                id,
                slot,
                sql,
                rows,
                timeout,
                collect_stats: collect_stats.unwrap_or(false),
                result_id,
                need: crate::db_engine::RefcursorNeed::OutBind,
            })
            .await
            .map_err(|fallback| {
                if fallback.starts_with("fallback-session-lost|")
                    || fallback.starts_with("probe-failed|")
                {
                    fallback
                } else {
                    format!("{e}\n（自动改走 JVM 桥也没成：{fallback}）")
                }
            })
        }
        Err(e) => Err(e),
    }
}

/// 一条要改走 JVM 桥执行的语句（P0）。
///
/// 打成一个结构体而不是八个参数：调用点两处（判定命中、按报错兜底）都要把同样的东西
/// 原样传下去，参数列表一长，两边就容易少传一个（`slot` 少传会让兜底语句跑到另一条会话）。
struct JavaFallback<'a> {
    app: &'a AppHandle,
    st: &'a Arc<AppState>,
    id: &'a str,
    slot: Option<&'a str>,
    sql: &'a str,
    rows: u32,
    timeout: u32,
    collect_stats: bool,
    result_id: Option<&'a str>,
    need: crate::db_engine::RefcursorNeed,
}

/// JVM 桥的会话能不能直接复用：只有它**明确**回 `alive:true` 才算。
///
/// 三种返回都必须当「要重连」：`Err`（会话不存在 / 桥线程超时）、`Ok({alive:false})`
/// （连接已断）、字段缺失。反过来只认 `false` 就会漏掉第一种——桥在会话不存在时回的是
/// `err("会话不存在或已断开")`，不是 `Ok({alive:false})`，于是 `connect` 被跳过，
/// REF CURSOR 兜底第一次跑必然失败（6481e98 把原来的 `.is_err()` 改成了那个写法）。
fn java_session_reusable(ping: &Result<Value, String>) -> bool {
    matches!(ping, Ok(v) if v.get("alive").and_then(Value::as_bool) == Some(true))
}

/// 在 JVM 桥的临时会话上执行一条 Rust 引擎跑不了的语句。
///
/// 三条纪律，改这里之前先读完：
/// 1. **不占会话槽**：键是 `{引擎键}#java`，`live_slots` 只认数字后缀，所以它既不挤用户
///    的 3 个槽，也不会被空闲回收当成槽关掉；断开连接 / 释放槽时随宿主一起收；
/// 2. **不做假的无感**：结果里带 `fallback`，前端会把「这条走的是 JVM 桥」写进输出区。
///    悄悄换引擎执行，用户排查「为什么这条 SQL 的事务没算进去」时会被坑死；
/// 3. **绝不静默提交**：这个临时会话不归界面的事务条管。执行完先看它有没有未提交写入，
///    有就回滚并说明白——让用户以为提交了、实际挂在一条看不见的会话里，比直接报错更糟。
async fn exec_via_java(f: JavaFallback<'_>) -> Result<Value, String> {
    let JavaFallback {
        app,
        st,
        id,
        slot,
        sql,
        rows,
        timeout,
        collect_stats,
        result_id,
        need,
    } = f;
    let cfg = st.config.read().await.clone();
    let conn = find_conn(&cfg, id)?;
    // 兜底会话明确要 JVM：没有运行时就直接说，不要降级回 Rust —— 那条路执行
    // `open :1 for` 必然报 PLS-00707，比「去下载组件」难懂得多。
    if !jvm_ready(st, &cfg) {
        return Err(code_label("need-jvm", NO_JVM_HINT));
    }
    let key = java_key(&slot_key(id, slot)?);
    let handle = bridge_for(app, st, &cfg, &key, EngineKind::Java, id)?;
    // 连过一次就复用：桥的 `connect` 会先把旧连接关掉，等于每条语句重连一次库。
    // 用一个 ping 探活，顺带能拿到「这条会话有没有未提交写入」。
    let reuse = java_session_reusable(&call(handle.clone(), "ping", Vec::new(), T_META).await);
    if !reuse {
        // 兜底会话也是新会话：跟着当前生效的 schema 走，否则这条 SQL 里的无前缀表名
        // 会解析到登录账号的 schema，和同一条语句在槽里执行的结果对不上。
        let (cmd, args) = connect_args(
            &cfg,
            &conn_with_runtime_schema(st, &conn),
            None,
            false,
            EngineKind::Java,
        )?;
        call(handle.clone(), cmd, args, T_CONNECT).await?;
    }
    let limit = Duration::from_secs(u64::from(timeout) + 30);
    let mut v = call_with_reconnect(
        st,
        id,
        handle.clone(),
        "exec",
        exec_args(sql, rows, timeout, collect_stats, result_id),
        limit,
        None,
    )
    .await
    .map_err(|e| {
        if let Some(message) = e.strip_prefix("session-lost|") {
            code_label("fallback-session-lost", message)
        } else {
            e
        }
    })?;
    let pending = call(handle.clone(), "ping", Vec::new(), T_META)
        .await
        .ok()
        .and_then(|p| {
            p.get("tx")
                .and_then(|t| t.get("statements"))
                .and_then(Value::as_u64)
        })
        .unwrap_or(0);
    if pending > 0 {
        let _ = call(handle, "rollback", Vec::new(), T_META).await;
        return Err(code_label(
            "fallback-tx",
            &format!(
                "这条语句 Rust 引擎跑不了（{}），已改在 JVM 桥的临时会话里执行；\
                 但它在那个会话里留下了 {pending} 条未提交的写入，而那个会话不受这里的事务条管理，\
                 已经回滚以免你以为提交了。要执行会写库的这类语句，请把这条连接的引擎改成 JVM 桥。",
                need.reason()
            ),
        ));
    }
    if let Value::Object(map) = &mut v {
        map.insert(
            "fallback".into(),
            serde_json::json!({ "engine": "java", "reason": need.reason() }),
        );
    }
    Ok(v)
}

/// 「加载更多」：从上一次查询的游标接着取（`slot` 必须与执行时相同）。
#[tauri::command]
pub async fn db_more(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    max_rows: Option<u32>,
    slot: Option<String>,
) -> Result<Value, String> {
    let b = slot_bridge(&state, &id, slot.as_deref())?;
    let rows = max_rows.unwrap_or(500).clamp(1, 10_000);
    call(b, "more", vec![rows.to_string()], T_META).await
}

#[tauri::command]
pub async fn db_more_result(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    max_rows: Option<u32>,
    slot: Option<String>,
    result_id: String,
    fallback: Option<bool>,
) -> Result<Value, String> {
    validate_result_id(&result_id)?;
    let b = if fallback.unwrap_or(false) {
        // 结果归实际执行它的会话所有；宿主连接的状态不能决定兜底游标是否有效。
        let key = slot_key(&id, slot.as_deref())?;
        touch_slot(&key);
        existing_bridge(&state, &java_key(&key))
            .map_err(|_| code_label("cursor-closed", "结果所属的 JVM 兜底会话已关闭，请重新执行"))?
    } else {
        slot_bridge(&state, &id, slot.as_deref())?
    };
    let rows = max_rows.unwrap_or(500).clamp(1, 10_000);
    call(b, "more", vec![rows.to_string(), result_id], T_META).await
}

#[tauri::command]
pub async fn db_result_close(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    slot: Option<String>,
    result_id: String,
) -> Result<Value, String> {
    validate_result_id(&result_id)?;
    let key = slot_key(&id, slot.as_deref())?;
    let args = vec![result_id];
    let mut closed = false;
    // 关闭可重复调用；宿主或兜底会话已释放时无需重建连接。
    for key in [key.clone(), java_key(&key)] {
        if let Ok(b) = existing_bridge(&state, &key) {
            match call(b, "closeResult", args.clone(), T_META).await {
                Ok(out) => closed |= out.get("closed").and_then(Value::as_bool).unwrap_or(false),
                // 已断开的会话不能再续取，仍要继续清理另一端可能存在的结果。
                Err(e) if e.starts_with("session-lost|") => {}
                Err(e) => return Err(e),
            }
        }
    }
    Ok(serde_json::json!({"closed": closed}))
}

/// 按需取一格大文本的完整值。
///
/// 查询结果里 CLOB 只带前 8K 字符的预览（见 `db_rust::LOB_PREVIEW`）：整段 1MB 会让
/// 「500 行 × 2 个 CLOB」撑爆前端 16MB 结果预算，后面的行被整行裁掉。用户按 F4 打开
/// 详情（或点「加载完整值」）时才走这条命令，后端用「外层编号 + 取第 N 行」重新定位该行。
///
/// `max_chars` 的**单位随列类型**：文本是字符、二进制（RAW / LONG RAW / BLOB）是字节。
/// 默认与硬上限都是 [`crate::db_rust::LOB_VIEW_MAX`]（4 MiB），意思是「4 MB 以内的值
/// 一次取完」，二进制 hex 回来最多 8M 字符。
///
/// 🔴 **不要指望用 SQL 给 LONG RAW 分页**：2026-12-08 真库实测 `substr(long_raw_col, 1, 500)`
/// 直接 `ORA-00932 应为 CHAR 但获得 LONG BINARY`（`utl_raw.cast_to_raw` 也造不出 >2000 字节
/// 的样本，RAW 在 SQL 里就是 2000 上限）。所以这条路只能整段读、按上限裁，不能按 offset 续取。
///
/// `row_index` 是 `rows` 数组下标（不是显示顺序），前端直接给 `sel.r`。
/// 带绑定参数的查询暂不支持（会明确报错，不会猜）。
///
/// `direct` 为真时直接把原查询发下去（不再套「编号 + 取第 N 行」）：二进制列套了外层
/// 就只剩一个字节数组，取不到原值；调用前已限定必须是单行只读查询。
// Tauri 命令的参数必须平铺成前端 `invoke` 的键，无法收成一个结构体。
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn db_lob_value(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    sql: String,
    row_index: u32,
    column: String,
    slot: Option<String>,
    max_chars: Option<u32>,
    direct: Option<bool>,
) -> Result<Value, String> {
    let direct = direct.unwrap_or(false);
    if direct && !crate::db_engine::readonly_query(&sql) {
        return Err(code_label("sql", "完整二进制值只支持单行查询"));
    }
    let b = slot_bridge(&state, &id, slot.as_deref())?;
    let max = crate::db_rust::LOB_VIEW_MAX;
    let budget = max_chars
        .map(|v| (v as usize).min(max))
        .unwrap_or(max)
        .max(1024);
    call(
        b,
        "lobValue",
        vec![
            sql,
            row_index.to_string(),
            column,
            budget.to_string(),
            direct.to_string(),
        ],
        Duration::from_secs(180),
    )
    .await
}

/// 事务操作：`commit` / `rollback` / `autocommit-on` / `autocommit-off` / `status`。
///
/// 槽各自独立事务：带 `slot` 时只影响那条会话。`status` 走 `ping`，返回里带 `tx`。
#[tauri::command]
pub async fn db_tx(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    action: String,
    slot: Option<String>,
    password: Option<String>,
    fallback: Option<bool>,
) -> Result<Value, String> {
    let b = slot_bridge(&state, &id, slot.as_deref())?;
    if matches!(action.as_str(), "reconnect" | "reconnect-configured") {
        let target = if fallback == Some(true) {
            existing_bridge(&state, &java_key(&slot_key(&id, slot.as_deref())?))?
        } else {
            b
        };
        let cmd = if action == "reconnect-configured" {
            "reconnectConfigured"
        } else {
            "reconnect"
        };
        return call_with_reconnect(&state, &id, target, cmd, Vec::new(), T_CONNECT, password)
            .await;
    }
    let (cmd, args): (&'static str, Vec<String>) = match action.as_str() {
        "commit" => ("commit", vec![]),
        "rollback" => ("rollback", vec![]),
        "autocommit-on" => ("autocommit", vec!["true".into()]),
        "autocommit-off" => ("autocommit", vec!["false".into()]),
        // 用 `txStatus` 而不是 `ping`：除了探活，还回 `v$transaction` 的真源结论，
        // 让界面能纠正本地 DML 计数（手写 COMMIT / PL/SQL 内部提交会留下脏计数）。
        "status" => ("txStatus", vec![]),
        other => return Err(format!("未知事务操作：{other}")),
    };
    call(b, cmd, args, Duration::from_secs(60)).await
}

/// 切换**这条会话**的默认 schema（`alter session set current_schema = …`）。
///
/// 为什么不干脆让前端把 `alter session` 当普通 SQL 发下来：那条路会被只读策略拦
/// （`readonly_query` 明确拒绝 alter session），还会算进事务条与执行历史。这条命令走
/// 引擎的专用入口，不计事务；切换后旧结果的分页游标失效。
///
/// 安全性：schema 名是标识符，**绑不进绑定变量**，只能拼串，所以先按 Oracle 标识符的
/// 字符集校验（`db_conns::valid_schema`）。空串 = 回到登录账号自己的 schema。
///
/// 事务安全：`alter session` 是会话控制语句，不隐式提交当前事务（Oracle Concepts），
/// 所以在有未提交 update 的会话上切 schema 不会把那些改动提交掉。
#[tauri::command]
pub async fn db_set_schema(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    schema: String,
    slot: Option<String>,
) -> Result<Value, String> {
    let name = crate::db_conns::normalize_schema(&schema);
    if !name.is_empty() && !crate::db_conns::valid_schema(&name) {
        return Err(code_label(
            "sql",
            &format!(
                "「{name}」不是一个合法的 schema 名：只能字母开头，其余用字母、数字、下划线，最长 128 个字符"
            ),
        ));
    }
    let b = slot_bridge(&state, &id, slot.as_deref())?;
    let out = call(b, "setSchema", vec![name.clone()], Duration::from_secs(30)).await?;
    // schema 在界面上是**连接级**概念（左栏表树走 primary、SQL 走各自的槽），所以这条连接
    // 上其它活着的会话一起切。只切一条会让「树里是 A、执行时解析到 B」这种错位重新出现。
    //
    // 其它会话切失败不让整次操作失败：那条会话可能正好断线，重新连上时会按下面记下的
    // 值自动切回来。把原因带回去让调用方决定要不要提示。
    let mut warnings: Vec<String> = Vec::new();
    let target = slot_key(&id, slot.as_deref())?;
    let mut keys: Vec<String> = vec![id.clone(), java_key(&id)];
    for n in live_slots(&state, &id) {
        let k = format!("{id}#{n}");
        keys.push(java_key(&k));
        keys.push(k);
    }
    for key in keys {
        if key == target {
            continue;
        }
        if let Ok(h) = existing_bridge(&state, &key) {
            if let Err(e) = call(h, "setSchema", vec![name.clone()], Duration::from_secs(30)).await
            {
                warnings.push(format!("{key}: {e}"));
                // 🔴 切不动的会话不能留着：它停在**旧** schema 上，而界面已经按新 schema 显示，
                // 这个槽接下来的查询就会读到另一个方案的同名对象（正是「schema 漂移」的形态）。
                // 丢掉句柄，下次用的时候按上面记下的新值重建会话。
                drop_bridge(state.inner(), &key);
                forget_slot(&key);
            }
        }
    }
    // 记住这次选择：新槽 / 兜底会话 / 重连都按它建。空串也要记（= 明确切回登录账号）。
    if let Ok(mut m) = state.db_schemas.lock() {
        m.insert(id, name);
    }
    let mut v = out;
    if !warnings.is_empty() {
        if let Some(obj) = v.as_object_mut() {
            obj.insert("warnings".to_string(), serde_json::json!(warnings));
        }
    }
    Ok(v)
}

/// 元数据：`tables` / `ncNames` / `columnsZh` / `columns` / `indexes` / `ddl` / `explain` /
/// `sessions` / `objects` / `locate` / `source`。`arg` 是表名或对象名（columnsZh 时是逗号分隔的
/// 一批表名；explain 时是 SQL；sessions、objects 不需要参数）；`arg2` 目前只有 `ddl` 用，
/// 表示对象类型（包/过程/序列…，空 = 按表处理）；`slot` 只有 `explain` 用，
/// 表示在标签的独立会话上执行（与「停止」按钮的取消目标一致）。
#[tauri::command]
pub async fn db_meta(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    kind: String,
    arg: Option<String>,
    arg2: Option<String>,
    slot: Option<String>,
) -> Result<Value, String> {
    let b = existing_bridge(&state, &id)?;
    // 列中文名要两个引擎各走各的取数方式（Rust 用绑定变量、JVM 桥用 `query`），
    // 所以不进下面的「kind → 桥命令」映射，直接走 EngineHandle；拼装统一在 db_zh。
    if kind == "columnsZh" {
        let names = arg.unwrap_or_default();
        return tauri::async_runtime::spawn_blocking(move || b.columns_zh(&names, T_META))
            .await
            .map_err(|e| format!("调用数据库桥失败：{e}"))?
            .map_err(|e| {
                if e.code == "timeout" || e.code == "spawn" {
                    code_label("bridge", &e.message)
                } else {
                    map_sql_error(&e.message)
                }
            });
    }
    let cmd: &'static str = match kind.as_str() {
        "tables" => "tables",
        "ncNames" => "ncNames",
        "columns" => "columns",
        "arguments" => "arguments",
        "indexes" => "indexes",
        "ddl" => "ddl",
        "explain" => "explain",
        "sessions" => "sessions",
        "objects" => "objects",
        "locate" => "locate",
        "source" => "source",
        "schemas" => "schemas",
        other => return Err(format!("未知元数据类型：{other}")),
    };
    // 执行计划可以跑在 SQL 标签自己的独立会话上：用户的「停止」按钮取消的就是那条会话。
    // 以前固定走 primary，标签有槽时取消的是空闲槽，primary 上的计划照跑到超时。
    let b = if cmd == "explain" && slot.as_deref().is_some_and(|s| !s.trim().is_empty()) {
        slot_bridge(&state, &id, slot.as_deref())?
    } else {
        b
    };
    if arg2.is_some() && arg.is_none() {
        return Err(format!("{cmd} 的第二个参数不能脱离第一个单独给"));
    }
    let args: Vec<String> = arg.into_iter().chain(arg2).collect();
    // 这几个不需要参数。加新 kind 时别忘了把「无参」的也列进来，否则会被下面这段拦掉
    if !matches!(
        cmd,
        "tables" | "ncNames" | "sessions" | "objects" | "schemas"
    ) && args.is_empty()
    {
        return Err(format!("{cmd} 需要参数"));
    }
    // 元数据查询同样要能「闲置 → 探测 → 重连 → 继续跑」：用户回来第一件事常常是
    // 点开一张表或看 DDL，而不是先在编辑器里执行一条 SQL。以前这些走普通 call，
    // 连接被服务端收掉后直接失败，只有执行类命令有自动恢复。
    // 名单在 `db_engine::call_guarded` 的 `auto_recover`，只有只读命令在里面。
    call_with_reconnect(&state, &id, b, cmd, args, T_META, None).await
}

/// 退出前的「这条连接上所有会话」事务操作：primary + 每个独立会话槽一起提交/回滚。
///
/// 为什么不复用 `db_tx` 在前端循环：槽是后端的内部记账，前端只知道 primary 的 id；
/// 让它去枚举槽等于把内部结构再抄一份到界面。只允许 commit / rollback——
/// 退出场景里切自动提交没有意义。
///
/// 一条失败不中断其余（别的会话的写入也别丢），最后把第一个错误报上去。
#[tauri::command]
pub async fn db_tx_all(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    action: String,
) -> Result<(), String> {
    let cmd: &'static str = match action.as_str() {
        "commit" => "commit",
        "rollback" => "rollback",
        other => return Err(format!("未知事务操作：{other}")),
    };
    let mut keys = vec![id.clone()];
    keys.extend(
        live_slots(&state, &id)
            .into_iter()
            .map(|n| format!("{id}#{n}")),
    );
    let mut first_err: Option<String> = None;
    for key in keys {
        let Ok(h) = existing_bridge(&state, &key) else {
            continue;
        };
        if let Err(e) = call(h, cmd, vec![], Duration::from_secs(30)).await {
            first_err.get_or_insert(e);
        }
    }
    match first_err {
        Some(e) => Err(e),
        None => Ok(()),
    }
}

// ───────────────────────── 表结构缓存与出包核对 ─────────────────────────

/// 表结构缓存、悬停、出包核对用哪个库：最近一次在数据库页用过的连接，
/// 其次第一条连接，再其次 prop.xml 的基础数据源（老用户还没打开过新数据库页时）。
pub(crate) fn current_db(cfg: &AppConfig) -> Result<(Option<String>, String, String), String> {
    let pick = cfg
        .db_active
        .as_deref()
        .and_then(|id| cfg.db_conns.iter().find(|c| c.id == id))
        .or_else(|| cfg.db_conns.first());
    if let Some(c) = pick {
        return Ok((Some(c.id.clone()), c.url.clone(), c.user.clone()));
    }
    let prop = read_prop(cfg);
    let url = cfg
        .db_url
        .clone()
        .or_else(|| prop.as_ref().map(|p| p.url.clone()))
        .ok_or_else(|| "还没有数据库连接：到数据库页添加一个".to_string())?;
    let user = cfg
        .db_user
        .clone()
        .or_else(|| prop.as_ref().map(|p| p.user.clone()))
        .unwrap_or_default();
    Ok((None, url, user))
}

/// 缓存键里的用户名统一小写：prop.xml 写 `aier633`，库里回来的是 `AIER633`。
fn cache_file(dir: &Path, url: &str, user: &str) -> PathBuf {
    db_schema::cache_path(dir, url, &user.to_lowercase())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SchemaStatus {
    pub has: bool,
    pub url: String,
    pub user: String,
    /// 拉取时刻（Unix 秒），没有缓存时是 0。
    pub fetched_at: u64,
    pub age_secs: u64,
    pub tables: usize,
    pub columns: usize,
    /// 对应的连接 id（没有连接配置时为空）。
    pub conn_id: Option<String>,
}

fn status_of(
    cache: Option<&db_schema::SchemaCache>,
    conn_id: Option<String>,
    url: &str,
    user: &str,
) -> SchemaStatus {
    let now = db_schema::now_secs();
    let (has, fetched_at, tables, columns) = match cache {
        Some(c) => (true, c.fetched_at, c.tables.len(), c.column_count()),
        None => (false, 0, 0, 0),
    };
    SchemaStatus {
        has,
        url: url.to_string(),
        user: user.to_string(),
        fetched_at,
        age_secs: if has {
            now.saturating_sub(fetched_at)
        } else {
            0
        },
        tables,
        columns,
        conn_id,
    }
}

fn load_cache(dir: &Path, url: &str, user: &str) -> Option<db_schema::SchemaCache> {
    let lower = user.to_lowercase();
    db_schema::load(&cache_file(dir, url, user), url, &lower)
        .or_else(|| db_schema::load(&db_schema::cache_path(dir, url, user), url, user))
}

/// 进程内表结构缓存副本：悬停/核对高频调用 load_cache 会每次全量读盘+解析数 MB JSON。
/// 以「双候选路径 + 各自 mtime」为键复用 Arc；db_schema_sync 落盘改 mtime 自动失效。
///
/// 🔴 为什么是**多条**而不是一个槽：测试库与生产库两个标签页来回切时，单槽必然 miss，
/// 每次都要重解析数 MB JSON。而 key 里带 mtime ⇒ 每次落盘都生成新 key、旧 key 永不
/// 命中，所以必须有容量上限，否则长开的进程会一直涨（每份缓存可达几十 MB）。
const SCHEMA_MEMO_SLOTS: usize = 4;
static SCHEMA_MEMO: std::sync::Mutex<Vec<(String, std::sync::Arc<db_schema::SchemaCache>)>> =
    std::sync::Mutex::new(Vec::new());

fn load_cache_cached(
    dir: &Path,
    url: &str,
    user: &str,
) -> Option<std::sync::Arc<db_schema::SchemaCache>> {
    let primary = cache_file(dir, url, user);
    let secondary = db_schema::cache_path(dir, url, user);
    let stamp = |p: &Path| {
        std::fs::metadata(p)
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0)
    };
    let key = format!(
        "{}|{}|{}|{}",
        primary.display(),
        stamp(&primary),
        secondary.display(),
        stamp(&secondary)
    );
    // `Vec` 当小 LRU 用：命中就挪到末尾，常用的那条不会被「最旧」淘汰掉。
    if let Ok(mut g) = SCHEMA_MEMO.lock() {
        if let Some(pos) = g.iter().position(|(k, _)| k == &key) {
            let hit = g.remove(pos);
            let arc = hit.1.clone();
            g.push(hit);
            return Some(arc);
        }
    }
    let arc = std::sync::Arc::new(load_cache(dir, url, user)?);
    if let Ok(mut g) = SCHEMA_MEMO.lock() {
        if g.len() >= SCHEMA_MEMO_SLOTS {
            g.remove(0);
        }
        g.push((key, arc.clone()));
    }
    Some(arc)
}

/// 表结构缓存的状态（不连库，只读本地文件）。
#[tauri::command]
pub async fn db_schema_status(
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<SchemaStatus, String> {
    let cfg = state.config.read().await.clone();
    let (id, url, user) = current_db(&cfg)?;
    let config_dir = state.config_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let cache = load_cache(&config_dir, &url, &user);
        status_of(cache.as_ref(), id, &url, &user)
    })
    .await
    .map_err(|e| format!("读取缓存状态失败：{e}"))
}

/// 从库里把表结构整个拉一遍落盘。要求当前连接已经连上（不偷偷连库）。
///
/// 使用有序键续读字典，每批最多 1000 列；不再让 JDBC 从头 skip 或生成整库 JSON。
#[tauri::command]
pub async fn db_schema_sync(
    state: tauri::State<'_, Arc<AppState>>,
    id: Option<String>,
) -> Result<SchemaStatus, String> {
    static SYNC: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    let _permit = SYNC
        .try_acquire()
        .map_err(|_| code_label("busy", "已有表结构同步正在进行"))?;
    let st = state.inner().clone();
    let cfg = st.config.read().await.clone();
    let (active, url, user) = match id.as_deref() {
        Some(i) => {
            let c = find_conn(&cfg, i)?;
            (Some(c.id), c.url, c.user)
        }
        None => current_db(&cfg)?,
    };
    let key = active
        .clone()
        .ok_or_else(|| code_label("not-connected", "先在数据库页添加并连上一个连接"))?;
    let bridge = existing_bridge(&st, &key)
        .map_err(|_| code_label("not-connected", "先在数据库页连上这个库，再拉表结构"))?;
    // Both supported engines expose bounded, read-only schemaBatch. Keyset batches avoid
    // JDBC getColumns repeatedly skipping its entire prefix or one enormous JSON reply.
    tauri::async_runtime::spawn_blocking(move || {
        // A dropped invoke future cannot release single-flight while its blocking work continues.
        let _permit = _permit;
        let mut cache =
            db_schema::SchemaCache::build(&url, &user.to_lowercase(), db_schema::now_secs(), &[]);
        let mut after = (String::new(), String::new());
        let deadline = std::time::Instant::now() + Duration::from_secs(300);
        loop {
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            if remaining.is_zero() {
                return Err(code_label("timeout", "表结构同步超时，原缓存保持不变"));
            }
            let sql = schema_batch_sql(&after.0, &after.1);
            let out = bridge
                .call_blocking("schemaBatch", &[&sql, "1000"], remaining)
                .map_err(|e| code_label(&e.code, &e.message))?;
            let rows = out
                .get("rows")
                .and_then(Value::as_array)
                .ok_or_else(|| code_label("sql", "表结构批次响应无效"))?;
            if rows.is_empty() {
                break;
            }
            for row in rows {
                let table = row.get(0).and_then(Value::as_str).ok_or("表名缺失")?;
                let column = row.get(1).and_then(Value::as_str).ok_or("列名缺失")?;
                let ty = row.get(2).and_then(Value::as_str).unwrap_or("");
                let size = row
                    .get(3)
                    .and_then(|v| v.as_i64().or_else(|| v.as_str()?.parse().ok()))
                    .unwrap_or(0);
                cache
                    .tables
                    .entry(table.to_lowercase())
                    .or_insert_with(|| db_schema::CachedTable {
                        kind: "TABLE".into(),
                        columns: Default::default(),
                    })
                    .columns
                    .insert(column.to_lowercase(), db_schema::fmt_type(ty, size as i32));
                after = (table.to_owned(), column.to_owned());
            }
            if rows.len() < 1000 {
                break;
            }
        }
        if cache.tables.is_empty() {
            return Err(code_label("sql", "库里没读到任何列定义，请检查账号权限"));
        }
        db_schema::save(&cache_file(&st.config_dir, &url, &user), &cache)?;
        Ok(status_of(Some(&cache), active, &url, &user))
    })
    .await
    .map_err(|e| format!("表结构同步任务失败：{e}"))?
}

fn schema_batch_sql(table: &str, column: &str) -> String {
    // 不能查 `user_tab_columns`：那是**登录账号**的字典，而表树、查询、补全都跟着
    // `current_schema` 走。切过 schema 之后两边不一致 —— 补全给错列，
    // 出包前的字段核对会大量误报「表不存在」。
    const SRC: &str = "all_tab_columns where owner = sys_context('userenv','current_schema')";
    if table.is_empty() {
        return format!("select * from (select table_name, column_name, data_type, nvl(nullif(char_length,0),nvl(data_precision,0)) sz from {SRC} order by table_name,column_name) where rownum <= 1000");
    }
    let table = table.replace('\'', "''");
    let column = column.replace('\'', "''");
    format!("select * from (select table_name, column_name, data_type, nvl(nullif(char_length,0),nvl(data_precision,0)) sz from {SRC} where (table_name > '{table}' or (table_name = '{table}' and column_name > '{column}')) order by table_name,column_name) where rownum <= 1000")
}

/// A single application timer owns reclamation; no timer/thread per connection.
pub async fn reclaim_idle_db_slots(state: &AppState) {
    let ids: std::collections::BTreeSet<String> = slot_touch()
        .lock()
        .map(|slots| {
            slots
                .keys()
                .filter_map(|k| k.split_once('#').map(|(id, _)| id.to_owned()))
                .collect()
        })
        .unwrap_or_default();
    for id in ids {
        sweep_idle_slots(state, &id).await;
    }
}

/// 空闲保活：给 primary 会话定时发一次探测，让防火墙 / `SQLNET.EXPIRE_TIME` 别把它收掉。
///
/// **为什么不放在前端 `setInterval`**：窗口最小化或被别的窗口挡住时，Chromium 会把
/// 定时器节流到分钟级甚至暂停——而「切去别的软件干活、半小时后回来」正是最需要保活的
/// 时刻。只有后端定时器不受影响。
///
/// **为什么只保 primary**：槽是给 SQL 标签用的临时会话，空闲本来就会回收
/// （[`SLOT_IDLE`]）。保活它们等于把 3 个槽永久占住，用户再想开新会话就没额度了。
///
/// 每轮都重新读配置：用户关掉保活、改间隔、删连接，下一分钟就生效，不需要重启。
pub async fn keep_alive_primaries(state: &AppState) {
    let cfg = state.config.read().await.clone();
    let engines: std::collections::HashMap<String, std::sync::Arc<crate::db_engine::EngineHandle>> =
        match state.db.lock() {
            Ok(map) => map.clone(),
            Err(_) => return,
        };
    let jobs: Vec<(String, std::sync::Arc<crate::db_engine::EngineHandle>, u32)> = cfg
        .db_conns
        .iter()
        .map(|c| (c, crate::db_conns::normalize_keep_alive(c.keep_alive_sec)))
        .filter(|(_, sec)| *sec > 0)
        .filter_map(|(c, sec)| engines.get(&c.id).map(|h| (c.id.clone(), h.clone(), sec)))
        .collect();
    for (id, handle, sec) in jobs {
        let idle = Duration::from_secs(sec as u64);
        let done = tauri::async_runtime::spawn_blocking(move || handle.keepalive(idle)).await;
        match done {
            // 探不通**不在这里重连**：后台悄悄重连会抢会话（尤其是有未提交事务时），
            // 而用户的感受是「界面上的连接状态自己变了」。留给下一次操作走既有的
            // 探测 → 自动重连流程，那条路有明确的提示与事务拦截。
            Ok(crate::db_engine::KeepAlive::Dead) => {
                log::info!("连接「{id}」的空闲保活探测失败，等下一次操作时自动重连");
            }
            Ok(crate::db_engine::KeepAlive::Alive) => log::debug!("连接「{id}」保活探测正常"),
            Ok(_) => {}
            Err(e) => log::warn!("连接「{id}」的保活任务异常：{e}"),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbColumn {
    pub name: String,
    #[serde(rename = "type")]
    pub type_name: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbTableColumns {
    pub table: String,
    pub columns: Vec<DbColumn>,
    /// 来自本地缓存（界面显示「缓存」而不是「现查」）。
    pub from_cache: bool,
}

/// 单表字段（Java 悬停卡片用）。有缓存走缓存；没缓存且当前连接已连上就现查一次。
#[tauri::command]
pub async fn db_columns(
    state: tauri::State<'_, Arc<AppState>>,
    table: String,
) -> Result<DbTableColumns, String> {
    let cfg = state.config.read().await.clone();
    let (id, url, user) = current_db(&cfg)?;
    // 缓存读盘+解析数 MB JSON 放 blocking 线程，别卡 async worker；进程内 memo 免重复解析。
    let config_dir = state.config_dir.clone();
    let table_key = table.to_lowercase();
    let cols = tauri::async_runtime::spawn_blocking(move || {
        load_cache_cached(&config_dir, &url, &user).and_then(|c| {
            c.tables.get(&table_key).map(|t| {
                t.columns
                    .iter()
                    .map(|(n, ty)| DbColumn {
                        name: n.clone(),
                        type_name: ty.clone(),
                    })
                    .collect::<Vec<_>>()
            })
        })
    })
    .await
    .map_err(|e| format!("读取表结构缓存失败：{e}"))?;
    if let Some(columns) = cols {
        return Ok(DbTableColumns {
            table,
            columns,
            from_cache: true,
        });
    }
    let key = id.ok_or_else(|| code_label("not-connected", "还没有数据库连接"))?;
    let b = existing_bridge(&state, &key)?;
    let out = call(b, "columns", vec![table.clone()], Duration::from_secs(60)).await?;
    let columns = out
        .get("columns")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|c| DbColumn {
                    name: c
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    type_name: c
                        .get("full")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(DbTableColumns {
        table,
        columns,
        from_cache: false,
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedTables {
    pub tables: Vec<String>,
    pub fetched_at: u64,
    pub url: String,
    pub user: String,
}

/// 缓存里的全部表名（不连库）。没缓存时返回空列表（不是错误）。
#[tauri::command]
pub async fn db_cached_tables(
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<CachedTables, String> {
    let cfg = state.config.read().await.clone();
    let (_, url, user) = current_db(&cfg)?;
    let config_dir = state.config_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let cache = load_cache(&config_dir, &url, &user);
        match cache {
            Some(c) => CachedTables {
                tables: c.tables.keys().cloned().collect(),
                fetched_at: c.fetched_at,
                url,
                user,
            },
            None => CachedTables {
                tables: Vec::new(),
                fetched_at: 0,
                url,
                user,
            },
        }
    })
    .await
    .map_err(|e| format!("读取缓存表清单失败：{e}"))
}

/// 指定连接的表结构缓存（SQL 补全用：表名 → 字段名与类型）。没缓存返回 null。
#[tauri::command]
pub async fn db_schema_cache(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
) -> Result<Option<Value>, String> {
    let cfg = state.config.read().await.clone();
    let c = find_conn(&cfg, &id)?;
    let config_dir = state.config_dir.clone();
    // 大库缓存的读盘、JSON 解析及组装不占用异步命令线程。
    tauri::async_runtime::spawn_blocking(move || -> Result<Option<Value>, String> {
        let Some(cache) = load_cache(&config_dir, &c.url, &c.user) else {
            return Ok(None);
        };
        let mut tables = serde_json::Map::new();
        for (name, t) in &cache.tables {
            let cols: Vec<Value> = t
                .columns
                .iter()
                .map(|(n, ty)| serde_json::json!([n, ty]))
                .collect();
            tables.insert(name.clone(), Value::Array(cols));
        }
        Ok(Some(
            serde_json::json!({ "fetchedAt": cache.fetched_at, "tables": tables }),
        ))
    })
    .await
    .map_err(|e| format!("读取表结构缓存失败：{e}"))?
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckIssue {
    /// `table`（表不存在）或 `column`（字段不存在）。
    pub kind: String,
    pub table: String,
    pub column: Option<String>,
    pub rel: String,
    pub abs: String,
    pub line: usize,
    pub suggestions: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceCheck {
    pub files: usize,
    pub skipped: usize,
    pub tables: usize,
    pub columns: usize,
    pub missing_tables: usize,
    pub missing_columns: usize,
    pub issues: Vec<CheckIssue>,
    pub schema_tables: usize,
    pub schema_age_secs: u64,
}

/// 出包前核对：源码里引用的表和字段，在库里是不是真的存在。
///
/// 只报「确定对不上」的：表名不在库里就算不存在；字段只有在别名能解析到表、
/// 且该表（们）里都没有这个列时才报。宁可漏报不误报。
#[tauri::command]
pub async fn db_check_sources(
    state: tauri::State<'_, Arc<AppState>>,
    files: Vec<String>,
) -> Result<SourceCheck, String> {
    let st = state.inner().clone();
    let cfg = st.config.read().await.clone();
    let (_, url, user) = current_db(&cfg)?;
    let config_dir = st.config_dir.clone();
    let cache =
        tauri::async_runtime::spawn_blocking(move || load_cache_cached(&config_dir, &url, &user))
            .await
            .map_err(|e| format!("读取表结构缓存失败：{e}"))?
            .ok_or_else(|| code_label("need-schema", "还没有表结构缓存，先连库拉一次"))?;
    let root = cfg
        .workspace_root
        .clone()
        .ok_or_else(|| "还没打开工作区".to_string())?;

    let index = cache.index();
    let schema_tables = cache.tables.len();
    let schema_age_secs = db_schema::now_secs().saturating_sub(cache.fetched_at);
    let roots = vec![root.clone()];

    tauri::async_runtime::spawn_blocking(move || {
        let mut issues: Vec<CheckIssue> = Vec::new();
        let mut seen_t: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
        let mut n_files = 0usize;
        let mut n_skip = 0usize;
        let mut n_cols = 0usize;

        for f in &files {
            let Ok(abs) = crate::security::path::resolve_safe_path(f, &roots, &[], true) else {
                n_skip += 1;
                continue;
            };
            let Ok(fc) = crate::workspace::read_text_file(&abs) else {
                n_skip += 1;
                continue;
            };
            n_files += 1;
            let abs_disp = crate::security::path::display_path(&abs);
            let rel = rel_of(&abs_disp, &root);
            let refs = sql_refs::parse(&fc.text);
            for t in &refs.tables {
                seen_t.insert(t.name.to_lowercase());
            }
            n_cols += refs.columns.len();
            for it in sql_refs::check_file(&rel, &refs, &index) {
                issues.push(CheckIssue {
                    kind: match it.kind {
                        sql_refs::IssueKind::MissingTable => "table".to_string(),
                        sql_refs::IssueKind::MissingColumn => "column".to_string(),
                    },
                    table: it.table,
                    column: it.column,
                    rel: it.file,
                    abs: abs_disp.clone(),
                    line: it.line,
                    suggestions: it.suggestions,
                });
            }
        }

        let missing_tables = issues.iter().filter(|i| i.kind == "table").count();
        let missing_columns = issues.iter().filter(|i| i.kind == "column").count();
        issues.sort_by(|a, b| a.rel.cmp(&b.rel).then_with(|| a.line.cmp(&b.line)));

        SourceCheck {
            files: n_files,
            skipped: n_skip,
            tables: seen_t.len(),
            columns: n_cols,
            missing_tables,
            missing_columns,
            issues,
            schema_tables,
            schema_age_secs,
        }
    })
    .await
    .map_err(|e| format!("核对失败：{e}"))
}

/// 相对工作区根的展示路径；不在根下就原样给绝对路径。
fn rel_of(abs: &str, root: &str) -> String {
    let a = abs.replace('\\', "/");
    let r = root.replace('\\', "/");
    let r = r.trim_end_matches('/');
    a.strip_prefix(r)
        .map(|s| s.trim_start_matches('/').to_string())
        .unwrap_or(a)
}

#[cfg(test)]
mod tests {
    /// 两个库来回切时前一个的解析结果必须还在（单槽缓存在这里必然 miss）。
    ///
    /// 判据用 `Arc::ptr_eq`：命中才可能是同一个分配，未命中一定会重新 parse 出新 Arc。
    #[test]
    fn 表结构缓存能同时留住多个库且按_lru_淘汰() {
        let dir = crate::test_support::tmp("schema-memo");
        let write = |url: &str, table: &str| {
            let cache = super::db_schema::SchemaCache::build(
                url,
                "u",
                1,
                &[(table.to_string(), "C1".to_string(), "VARCHAR2".to_string())],
            );
            super::db_schema::save(&super::db_schema::cache_path(&dir, url, "u"), &cache).unwrap();
        };
        let urls: Vec<String> = (0..super::SCHEMA_MEMO_SLOTS + 1)
            .map(|i| format!("jdbc:oracle:thin:@127.0.0.1:1521:db{i}"))
            .collect();
        for (i, url) in urls.iter().enumerate() {
            write(url, &format!("TB{i}"));
        }

        // 两个库交替访问：都必须命中，不能互相把对方挤掉
        let a1 = super::load_cache_cached(&dir, &urls[0], "u").unwrap();
        let b1 = super::load_cache_cached(&dir, &urls[1], "u").unwrap();
        let a2 = super::load_cache_cached(&dir, &urls[0], "u").unwrap();
        assert!(
            std::sync::Arc::ptr_eq(&a1, &a2),
            "两个库来回切不该丢掉前一个的缓存"
        );
        assert!(a1.tables.contains_key("tb0"), "拿到的必须是本库的表");
        assert!(b1.tables.contains_key("tb1"));

        // 灌到超过上限：最久未用的被淘汰，再访问只能重新解析（新分配）
        for url in urls.iter() {
            super::load_cache_cached(&dir, url, "u").unwrap();
        }
        let a3 = super::load_cache_cached(&dir, &urls[0], "u").unwrap();
        assert!(
            !std::sync::Arc::ptr_eq(&a1, &a3),
            "超出容量后最久未用的该被淘汰"
        );
    }

    #[test]
    fn result_execution_protocol_keeps_legacy_prefix() {
        let legacy = super::exec_args("select 1 from dual", 500, 30, true, None);
        let named = super::exec_args("select 1 from dual", 500, 30, true, Some("result-1"));
        assert_eq!(&named[..4], legacy.as_slice());
        assert_eq!(named[4], "result-1");
        assert!(super::validate_result_id("result-1").is_ok());
        assert!(super::validate_result_id("   ").is_err());
        assert!(super::validate_result_id(&"a".repeat(129)).is_err());
    }
    #[test]
    fn result_cursor_errors_keep_their_codes_for_fetch_and_cleanup() {
        for code in ["cursor-closed", "cursor-limit"] {
            let out = super::engine_error(crate::java_bridge::BridgeError::new(
                code,
                "结果不可继续读取",
            ));
            assert_eq!(out, format!("{code}|结果不可继续读取"));
        }
    }
    #[test]
    fn non_sql_bridge_codes_are_not_relabelled_as_sql() {
        for code in ["other", "busy", "readonly", "budget", "stats"] {
            let out = super::engine_error(crate::java_bridge::BridgeError::new(
                code,
                "写入后的桥响应异常",
            ));
            assert_eq!(out, format!("{code}|写入后的桥响应异常"));
        }
    }
    #[test]
    fn schema_batches_seek_instead_of_skipping() {
        let first = super::schema_batch_sql("", "");
        assert!(!first.contains("table_name >"));
        let next = super::schema_batch_sql("A'TABLE", "COL");
        assert!(next.contains("table_name > 'A''TABLE'"));
        assert!(next.contains("column_name > 'COL'"));
        assert!(next.contains("order by table_name,column_name"));
        assert!(next.ends_with("rownum <= 1000"));
    }
    use super::*;

    use serde_json::json;

    /// 回归：桥在「会话不存在」时回的是 Err，不是 `Ok({alive:false})`。以前只把
    /// `Ok({alive:false})` 当「要 connect」，导致 REF CURSOR 兜底首次必失败。
    #[test]
    fn java_session_reusable_只认明确alive为真() {
        assert!(java_session_reusable(&Ok(
            json!({ "alive": true, "tx": { "statements": 0 } })
        )));
        assert!(!java_session_reusable(&Ok(json!({ "alive": false }))));
        assert!(
            !java_session_reusable(&Err("会话不存在或已断开（db#java）".to_string())),
            "会话不存在时桥返回 Err，必须重连"
        );
        assert!(!java_session_reusable(&Ok(json!({}))), "字段缺失不能当活着");
    }

    const SAMPLE: &str = r#"<?xml version="1.0" encoding='gb2312'?>
<root ClassType="nc.uap.plugin.studio.ui.preference.prop.PropInfo">
  <isEncode>true</isEncode>
  <dataSource>
    <dataSourceName>design</dataSourceName>
    <databaseUrl>jdbc:oracle:thin:@10.200.22.144:1521/aier260824</databaseUrl>
    <user>aier633</user>
    <password>mlboiblaogcdobfe</password>
    <databaseType>ORACLE11G</databaseType>
    <isBase>false</isBase>
  </dataSource>
  <dataSource>
    <dataSourceName>main</dataSourceName>
    <databaseUrl>jdbc:oracle:thin:@10.200.22.145:1521/aier</databaseUrl>
    <user>aier</user>
    <databaseType>ORACLE11G</databaseType>
    <isBase>true</isBase>
  </dataSource>
</root>"#;

    #[test]
    fn need_nc_home_发的是_code_竖线_文案() {
        let e = need_nc_home("JVM 桥需要 NC 安装目录");
        let (code, message) = e.split_once('|').expect("要是 code|message 形式");
        assert_eq!(code, "need-nc-home");
        assert_eq!(message, "JVM 桥需要 NC 安装目录");
        // 文案必须原样到达前端：friendlyDbError 对未知码走 default 分支直接回 message
        assert!(message.contains("NC 安装目录"));
    }

    #[test]
    fn 取_isbase_那个数据源() {
        let p = parse_prop(SAMPLE.as_bytes(), "t").expect("应能解析");
        assert_eq!(p.url, "jdbc:oracle:thin:@10.200.22.145:1521/aier");
        assert_eq!(p.user, "aier");
        assert!(p.password_encoded);
    }

    #[test]
    fn 没有_isbase_时退回第一个() {
        let xml = SAMPLE.replace("<isBase>true</isBase>", "<isBase>false</isBase>");
        let p = parse_prop(xml.as_bytes(), "t").unwrap();
        assert_eq!(p.user, "aier633");
    }

    #[test]
    fn 没有数据源要报错() {
        let e = parse_prop(b"<root></root>", "t").unwrap_err();
        assert!(e.contains("dataSource"), "{e}");
    }

    #[test]
    fn oracle_错误分类() {
        assert!(map_sql_error("ORA 1017：ORA-01017: 用户名/口令无效").starts_with("auth|"));
        assert_eq!(
            map_sql_error("ORA 942：表或视图不存在"),
            "sql|ORA 942：表或视图不存在"
        );
        assert!(map_sql_error("ORA-12541: TNS:no listener").starts_with("unreachable|"));
        assert!(map_sql_error("ORA 17002：IO 错误: Connection refused").starts_with("unreachable|"));
    }

    /// `session-desync` 必须原样透传到前端。
    ///
    /// 它携带的语义是「会话还在、这句的结果没确认（写入可能已生效）」，界面靠这个码
    /// 提示「先到库里核对再重试」。若落进 `map_sql_error` 被归成 `sql`，用户看到的
    /// 只是一条普通执行失败，顺手再点一次写回就可能重复落库。
    #[test]
    fn 错位后的结果未确认要原样发码() {
        let e = super::engine_error(db_bridge::BridgeError::new(
            "session-desync",
            "响应解析错位",
        ));
        assert_eq!(e, "session-desync|响应解析错位");
    }

    #[test]
    fn rust取消保留状态码() {
        let error = db_bridge::BridgeError::new("cancelled", "语句已中断");
        assert_eq!(super::engine_error(error), "cancelled|语句已中断");
    }

    /// 存不下口令（macOS 钥匙串被拒、系统不支持…）只能降级成「不记住」。
    ///
    /// 以前这里是 `protect(p)?`：勾着「记住」点添加，整条连接都存不下来。
    #[test]
    fn 口令存不下只降级不阻断保存() {
        let (enc, warn) = seal_with(Some("pw"), true, |_| Err("钥匙串被拒".into()));
        assert_eq!(
            enc,
            Some(None),
            "存不下就把旧密文清掉，别留着对不上的旧口令"
        );
        assert!(
            warn.expect("必须回一条警告").contains("下次连接"),
            "警告要说清后果"
        );
        // 不勾「记住」= 清掉旧的；没输口令 = 不动原来那份
        assert_eq!(
            seal_with(Some("pw"), false, |_| unreachable!()),
            (Some(None), None)
        );
        assert_eq!(seal_with(None, true, |_| unreachable!()), (None, None));
        assert_eq!(seal_with(Some(""), true, |_| unreachable!()), (None, None));
    }

    fn conn(id: &str, url: &str) -> DbConnConfig {
        DbConnConfig {
            id: id.into(),
            name: id.into(),
            env: "test".into(),
            source: "manual".into(),
            url: url.into(),
            user: "U".into(),
            prop_ds: None,
            password_dpapi: None,
            auto_commit: false,
            engine: String::new(),
            note: String::new(),
            default_schema: String::new(),
            no_stmt_cache: false,
            group: String::new(),
            color: String::new(),
            keep_alive_sec: crate::db_conns::KEEP_ALIVE_DEFAULT,
            init_sql: String::new(),
        }
    }

    /// 关缓存的开关必须**一直传到引擎侧**（追加为 `connect` 的第 6 个位置参数）。
    ///
    /// 两个容易踩的点，这个用例各钉一条：
    /// 1. 按「配置里写的引擎」决定带不带 —— 配置写 JVM 桥、本机没 Java 实际降级成纯 Rust 时，
    ///    开关会悄悄失效。所以不分引擎都带上（JVM 桥按位置只读前 5 项，多的不看）。
    /// 2. 只追加不改前 5 项的位置：schema 是第 4 参、autoCommit 第 3 参，Java 侧
    ///    `NcDbBridge.dispatch` 与 `db_rust::call` 都按位置取，插在中间会把它们顶错位。
    #[test]
    fn 关语句缓存的开关要作为第6个参数传给引擎() {
        let cfg = AppConfig::default();
        let mut c = conn("a", "jdbc:oracle:thin:@//h:1521/s");
        for kind in [
            crate::db_engine::EngineKind::Rust,
            crate::db_engine::EngineKind::Java,
        ] {
            let (cmd, args) =
                super::connect_args(&cfg, &c, Some("pw"), true, kind).expect("构造连接参数");
            assert_eq!(cmd, "connect");
            assert_eq!(args.len(), 6, "{kind:?} 下也必须是 6 个（含开关）");
            assert_eq!(args[3], "true", "autoCommit 还在第 3 参");
            assert_eq!(args[4], "", "schema 还在第 4 参，没被顶走");
            assert_eq!(args[5], "false", "默认开着语句缓存");
        }
        c.no_stmt_cache = true;
        let (_, args) = super::connect_args(
            &cfg,
            &c,
            Some("pw"),
            true,
            crate::db_engine::EngineKind::Rust,
        )
        .expect("构造连接参数");
        assert_eq!(args[5], "true", "开了开关要如实传下去");
    }

    /// 断线重连 / 新结果槽 / JVM 兜底会话都要用「运行期切过的 schema」建，不是配置初始值。
    ///
    /// 这就是「会话 schema 漂移」的收口点：`alter session` 只活在上一条会话里，
    /// 新会话一律靠连接参数里的 schema 重新设一次（见 `connect_args` 的最后一个参数）。
    /// 空串必须**覆盖**而不是被当成"没切过"——它表示「明确切回登录账号的默认 schema」。
    #[test]
    fn 重连要用运行期切过的schema而不是配置初始值() {
        let mut c = conn("a", "jdbc:oracle:thin:@//h:1521/s");
        c.default_schema = "DEV".into();
        assert_eq!(
            super::apply_runtime_schema(&c, Some("AIER633")).default_schema,
            "AIER633",
            "切过的 schema 必须压过配置初始值"
        );
        assert_eq!(
            super::apply_runtime_schema(&c, None).default_schema,
            "DEV",
            "从没切过才按配置"
        );
        assert_eq!(
            super::apply_runtime_schema(&c, Some("")).default_schema,
            "",
            "空串 = 切回登录账号，必须照样覆盖"
        );
    }

    #[test]
    fn 当前库优先取最近用过的连接() {
        let mut cfg = AppConfig {
            db_conns: vec![conn("a", "ua"), conn("b", "ub")],
            ..Default::default()
        };
        assert_eq!(current_db(&cfg).unwrap().1, "ua", "没用过时取第一条");
        cfg.db_active = Some("b".into());
        assert_eq!(current_db(&cfg).unwrap().0.as_deref(), Some("b"));
        cfg.db_active = Some("已删除".into());
        assert_eq!(
            current_db(&cfg).unwrap().1,
            "ua",
            "最近用过的被删了退回第一条"
        );
    }

    #[test]
    fn 手动连接没口令要求输入() {
        let e = resolve_password(&conn("a", "u"), None).unwrap_err();
        assert!(e.starts_with("need-password|"), "{e}");
        assert_eq!(resolve_password(&conn("a", "u"), Some("p")).unwrap(), "p");
    }

    #[test]
    fn 空闲槽有未提交写入时不能回收() {
        let ping = |v: Value| Ok::<Value, String>(v);
        // 超时 / 探测失败：一律留下（可能只是长查询还在占着会话）
        assert!(!idle_slot_reclaimable(&Err("bridge|超时".into())));
        // 连接已断：残留状态可以收
        assert!(idle_slot_reclaimable(&ping(
            json!({ "alive": false, "tx": { "autoCommit": false, "statements": 3 } })
        )));
        // 手动提交且改过东西：留下
        assert!(!idle_slot_reclaimable(&ping(
            json!({ "alive": true, "tx": { "autoCommit": false, "statements": 3 } })
        )));
        // 手动提交但没改过东西：可以收
        assert!(idle_slot_reclaimable(&ping(
            json!({ "alive": true, "tx": { "autoCommit": false, "statements": 0 } })
        )));
        // 自动提交：没有在途事务
        assert!(idle_slot_reclaimable(&ping(
            json!({ "alive": true, "tx": { "autoCommit": true, "statements": 3 } })
        )));
    }

    #[test]
    fn 会话槽键只接受数字槽名() {
        assert_eq!(slot_key("c1", None).unwrap(), "c1", "不传槽就是 primary");
        assert_eq!(slot_key("c1", Some("")).unwrap(), "c1");
        assert_eq!(slot_key("c1", Some("2")).unwrap(), "c1#2");
        // 槽名会拼进桥的会话名：允许任意字符串等于把前端输入当标识符用
        assert!(slot_key("c1", Some("2#3")).is_err());
        assert!(slot_key("c1", Some("abc")).is_err());
        assert_eq!(slot_key("c1", Some("123")).unwrap(), "c1#123");
        assert!(slot_key("c1", Some("18446744073709551616")).is_err());
    }

    #[test]
    fn 槽键能拆回连接与槽() {
        assert_eq!(split_slot_key("c1"), ("c1", None));
        assert_eq!(split_slot_key("c1#2"), ("c1", Some("2")));
        // 连接 id 里本来就可能带 #（老配置 / 手改），不是纯数字就别乱拆
        assert_eq!(split_slot_key("c#abc"), ("c#abc", None));
        // P0 的兜底会话归它所属的连接：退出确认里不能冒出「c1#java」这种假连接
        assert_eq!(split_slot_key(&java_key("c1")), ("c1", None));
        assert_eq!(split_slot_key(&java_key("c1#2")), ("c1", Some("2")));
    }

    #[test]
    fn 测试连接与读配置不共用一个会话键() {
        // 测试连接收尾会 `disconnect` + `drop_bridge(PROBE)`；而首次打开连接列表的
        // `propList`（`prop_sources`）完全可能与它同时发生。共用一个键的结果是：
        // 一边收尾，另一边正在跑的会话被拆掉——「第一次能测通，之后偶发会话不存在」。
        assert_ne!(PROBE, PROBE_CONF);
    }
}
