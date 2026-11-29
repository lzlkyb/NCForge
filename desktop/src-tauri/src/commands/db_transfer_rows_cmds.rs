//! 表 → 表 直连搬运（A 库表 → B 库表）：不落文件中转，边读边写。
//!
//! NC 现场搬基础数据（建账套、测试库刷数据）目前的路径是「导出成脚本 → 到另一个库跑」，
//! 中间那个文件既是手工步骤也是失真点（编码、日期格式、CLOB 截断）。这里直接两条会话对着搬。
//!
//! 三条设计约束：
//! 1. **两条临时会话**：源只读、目标自管事务。绝不借 primary——用户在自己标签里未提交的
//!    改动不能被这次搬运连带提交。
//! 2. **逐批提交**：每 `BATCH` 行一个事务。中途失败时前面的批已经在目标库里，返回结果里
//!    `copied` 就是真实落库行数——不能让用户以为「失败了所以一行都没进去」。
//! 3. **LOB 列直接拒绝**：源表读取虽然走 `execFull` 全量通道，但 CLOB 仍有 1M 上限，
//!    超限会挂上「只取前 1M」的中文标记。搬运是照着结果集文本拼 insert 的，那句标记
//!    会被当成正文写进目标库。宁可明确报错让人走导出脚本，也不给「看起来成功」的半个字段。
//!
//! 值一律按目标列类型拼字面量（复用 [`crate::sql_export::literal`]，与导入/导出同一条规则）。

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::Emitter;

use crate::commands::db_cmds::{call, drop_bridge, find_conn, open_temp_session_tx};
use crate::commands::db_write_safety::{
    contextual_error, is_uncertain_commit, public_uncertain_commit, uncertain_commit,
    uncertain_rollback, uncertain_write, write_outcome, WriteOutcome,
};
use crate::db_conns::valid_schema;
use crate::db_engine::{EngineHandle, EngineKind};
use crate::sql_export::literal;
use crate::state::AppState;

mod db_transfer_rows_sql;
use db_transfer_rows_sql::{check_filter, ident, insert_sql, insert_sql_all, plan_pairs, text_of};

/// 一批多少行提交一次。太大则中途失败丢得多，太小则提交次数太多拖慢。
const BATCH: usize = 200;
/// 一条 `INSERT ALL` 里拼多少行。
///
/// 🔴 原来是**逐行一次 `exec`**：`BATCH` 只控提交粒度，20 万行 = 20 万次 Oracle 往返，
/// 同城 1 ms/次也要三分多钟，跨机房更久。改批量后同样的批只发 2 次往返。
/// 100 行的理由与导入侧一致（见 `db_import_cmds::INSERT_ALL_ROWS`）。
const INSERT_ALL_ROWS: usize = 100;
/// 源表每页取多少行。与导出同量级：一页几百行不会把内存顶起来。
const PAGE: &str = "500";
/// 单条 insert 的超时。
const T_EXEC: Duration = Duration::from_secs(120);
/// 取页超时。
const T_PAGE: Duration = Duration::from_secs(300);
/// 搬运会话名序号。
static SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Endpoint {
    pub id: String,
    pub owner: String,
    pub table: String,
}

/// 源和目标指向同一张表。
///
/// 追加模式下这是「把表读一遍再插回自己」——行数直接翻倍，而且每批提交后不可回退；
/// 清空模式更糟：先 `delete` 再读，源会话的读一致性仍看得见旧行，等于白删重写。
/// 前后端都各挡一次（前端禁用按钮，后端拒绝请求），因为目标表名是自由输入。
fn same_table(a: &Endpoint, b: &Endpoint) -> bool {
    a.id == b.id
        && a.owner.trim().eq_ignore_ascii_case(b.owner.trim())
        && a.table.trim().eq_ignore_ascii_case(b.table.trim())
}

fn reject_self_transfer(a: &Endpoint, b: &Endpoint) -> Result<(), String> {
    if !same_table(a, b) {
        return Ok(());
    }
    Err(concat!(
        "源和目标是同一张表：追加模式会把这张表读一遍再插回去（行数翻倍，且每批提交后不可回退），",
        "清空模式等于白删重写。请改目标表名，或改用「导出 INSERT 脚本」在目标库执行。"
    )
    .to_string())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferRowsReq {
    pub from: Endpoint,
    pub to: Endpoint,
    /// 源里的过滤条件（拼在 `where` 后面）；含分号直接拒绝。
    pub filter: Option<String>,
    /// `append`（默认）/ `replace`（先清空目标表）。
    pub mode: Option<String>,
    pub transfer_id: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnPair {
    pub from: String,
    pub to: String,
    /// 目标列类型（拼字面量用），如 `DATE` / `NUMBER`。
    pub ty: String,
}

/// 搬运计划：同名同序的列会被搬，其余留在源里。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferPlan {
    pub pairs: Vec<ColumnPair>,
    /// 源有、目标没有的列（不搬）。
    pub skipped: Vec<String>,
    /// 目标有、源没有的列（写 null）。只用来提示，不阻断。
    pub extra: Vec<String>,
    /// 两侧都有的 LOB 列（有值就搬不了，见模块注释）。
    pub lobs: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferRowsOut {
    pub copied: usize,
    pub batches: usize,
    pub cleared: bool,
    pub canceled: bool,
    pub ms: u64,
}

/// 只读地算一遍计划：界面在真正搬运前要把「搬哪些列、哪些不搬」给人看。
#[tauri::command]
pub async fn db_transfer_plan(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    from: Endpoint,
    to: Endpoint,
) -> Result<TransferPlan, String> {
    reject_self_transfer(&from, &to)?;
    let st = state.inner().clone();
    let cfg = st.config.read().await.clone();
    let src = read_columns(&app, &st, &cfg, &from).await?;
    let dst = read_columns(&app, &st, &cfg, &to).await?;
    Ok(plan_pairs(&src, &dst))
}

#[tauri::command]
pub async fn db_transfer_rows(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    req: TransferRowsReq,
) -> Result<TransferRowsOut, String> {
    reject_self_transfer(&req.from, &req.to)?;
    let st = state.inner().clone();
    let t0 = Instant::now();
    let cfg = st.config.read().await.clone();
    let filter = req.filter.as_deref().unwrap_or("").trim().to_string();
    check_filter(&filter)?;
    let replace = req
        .mode
        .as_deref()
        .unwrap_or("append")
        .eq_ignore_ascii_case("replace");

    let cancel = register_cancel(&st.transfer_cancels, req.transfer_id);

    let prepared = async {
        let src_cols = read_columns(&app, &st, &cfg, &req.from).await?;
        if cancel.load(Ordering::SeqCst) {
            return Ok::<Option<TransferPlan>, String>(None);
        }
        let dst_cols = read_columns(&app, &st, &cfg, &req.to).await?;
        if cancel.load(Ordering::SeqCst) {
            return Ok(None);
        }
        let plan = plan_pairs(&src_cols, &dst_cols);
        if plan.pairs.is_empty() {
            return Err("两侧没有同名同序列，无法搬运（先对比结构，或用手工映射）".to_string());
        }
        if !plan.lobs.is_empty() {
            return Err(format!(
                concat!(
                    "源表这些列是大对象（{}）：全量取数通道对 CLOB 仍有 1M 上限，超过后会带截断标记，",
                    "搬运会把「标记 + 前半段正文」一起写进目标库。请改用「导出 INSERT 脚本」在目标库执行，",
                    "或先把这些列排除掉"
                ),
                plan.lobs.join("、")
            ));
        }
        Ok(Some(plan))
    }
    .await;

    let out = match prepared {
        Ok(Some(plan)) => {
            run_transfer(&app, &st, &cfg, &req, &plan, &filter, replace, &cancel).await
        }
        Ok(None) => Ok((0, 0, false, true)),
        Err(e) => Err(e),
    };
    st.transfer_cancels
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&req.transfer_id);
    out.map(|(copied, batches, cleared, canceled)| TransferRowsOut {
        copied,
        batches,
        cleared,
        canceled,
        ms: t0.elapsed().as_millis() as u64,
    })
}

fn register_cancel(cancels: &Mutex<HashMap<u64, Arc<AtomicBool>>>, id: u64) -> Arc<AtomicBool> {
    let flag = Arc::new(AtomicBool::new(false));
    cancels
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(id, flag.clone());
    flag
}

fn request_cancel(cancels: &Mutex<HashMap<u64, Arc<AtomicBool>>>, id: u64) -> bool {
    cancels
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&id)
        .is_some_and(|flag| {
            flag.store(true, Ordering::SeqCst);
            true
        })
}

/// 取消一次搬运：只置标志，当前批写完就停（在飞的 insert 必须知道结果）。
#[tauri::command]
pub fn db_transfer_rows_cancel(state: tauri::State<'_, Arc<AppState>>, id: u64) -> bool {
    request_cancel(&state.transfer_cancels, id)
}

#[allow(clippy::too_many_arguments)]
async fn run_transfer(
    app: &tauri::AppHandle,
    st: &AppState,
    cfg: &crate::config::AppConfig,
    req: &TransferRowsReq,
    plan: &TransferPlan,
    filter: &str,
    replace: bool,
    cancel: &std::sync::atomic::AtomicBool,
) -> Result<(usize, usize, bool, bool), String> {
    // 源只读 → 自动提交；目标要逐批 commit / 出错 rollback → 必须关掉自动提交。
    // 用同一个工厂、只差这一个布尔：两边都跟随运行期 schema，不会因为搬运跑到别的库。
    let src = open(app, st, cfg, &req.from, true).await?;
    let dst = match open(app, st, cfg, &req.to, false).await {
        Ok(v) => v,
        Err(e) => {
            drop_bridge(st, &src.0);
            return Err(e);
        }
    };
    let result = transfer_inner(app, &src, &dst, req, plan, filter, replace, cancel).await;
    if let Err(error) = &result {
        if is_uncertain_commit(error) {
            drop_bridge(st, &src.0);
            drop_bridge(st, &dst.0);
            return Err(public_uncertain_commit(error));
        }
        match call(dst.1.clone(), "rollback", vec![], T_EXEC).await {
            Ok(_) => {
                drop_bridge(st, &src.0);
                drop_bridge(st, &dst.0);
                return Err(contextual_error("本批已回滚", error));
            }
            Err(rollback_error) => {
                drop_bridge(st, &src.0);
                drop_bridge(st, &dst.0);
                return Err(uncertain_rollback(error, &rollback_error));
            }
        }
    }
    drop_bridge(st, &src.0);
    drop_bridge(st, &dst.0);
    result
}

#[allow(clippy::too_many_arguments)]
async fn transfer_inner(
    app: &tauri::AppHandle,
    src: &(String, Arc<EngineHandle>),
    dst: &(String, Arc<EngineHandle>),
    req: &TransferRowsReq,
    plan: &TransferPlan,
    filter: &str,
    replace: bool,
    cancel: &std::sync::atomic::AtomicBool,
) -> Result<(usize, usize, bool, bool), String> {
    let target = format!("{}.{}", ident(&req.to.owner), ident(&req.to.table));
    let mut cleared = false;
    if replace {
        call(
            dst.1.clone(),
            "exec",
            vec![format!("delete from {target}")],
            T_EXEC,
        )
        .await
        .map_err(|e| format!("清空目标表失败：{e}"))?;
        cleared = true;
    }

    let select = format!(
        "select {} from {}.{}{}",
        plan.pairs
            .iter()
            .map(|p| ident(&p.from))
            .collect::<Vec<_>>()
            .join(", "),
        ident(&req.from.owner),
        ident(&req.from.table),
        if filter.is_empty() {
            String::new()
        } else {
            format!(" where {filter}")
        }
    );

    // 🔴 源表读取走全量通道：只搬 8K 预览的 CLOB 会静默丢掉正文。
    // 目标表的 delete / 插入和列元数据查询都不涉及 CLOB 取数，保持普通 exec。
    let mut body = call(
        src.1.clone(),
        "execFull",
        vec![select, PAGE.to_string(), "300".to_string()],
        T_PAGE,
    )
    .await
    .map_err(|e| format!("读源表失败：{e}"))?;
    if body.get("kind").and_then(|k| k.as_str()) != Some("rows") {
        return Err("源表查询没有返回结果集".to_string());
    }

    let mut pending: Vec<Vec<Option<String>>> = Vec::new();
    let mut copied = 0usize;
    let mut batches = 0usize;
    let mut canceled = false;
    loop {
        if cancel.load(Ordering::SeqCst) {
            canceled = true;
            break;
        }
        let has_more = body
            .get("hasMore")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        for row in body
            .get("rows")
            .and_then(|r| r.as_array())
            .into_iter()
            .flatten()
        {
            let cells: Vec<Option<String>> = row
                .as_array()
                .map(|a| a.iter().map(text_of).collect())
                .unwrap_or_default();
            pending.push(cells);
            if pending.len() >= BATCH {
                copied += flush(app, dst, &target, plan, &mut pending, req.transfer_id).await?;
                batches += 1;
            }
        }
        if !has_more {
            break;
        }
        body = call(src.1.clone(), "more", vec![PAGE.to_string()], T_PAGE)
            .await
            .map_err(|e| format!("继续读源表失败：{e}"))?;
    }
    if cancel.load(Ordering::SeqCst) {
        canceled = true;
    }
    if canceled {
        match call(dst.1.clone(), "rollback", vec![], T_EXEC).await {
            Ok(_) => {
                return Ok((copied, batches, cleared && copied > 0, true));
            }
            Err(rollback_error) => {
                return Err(uncertain_rollback("取消搬运", &rollback_error));
            }
        }
    }
    if !pending.is_empty() {
        copied += flush(app, dst, &target, plan, &mut pending, req.transfer_id).await?;
        batches += 1;
    }
    // 空表 + 清空模式：delete 也要落地，否则用户以为表被清了。
    call(dst.1.clone(), "commit", vec![], T_EXEC)
        .await
        .map_err(|e| uncertain_commit(&e))?;
    Ok((copied, batches, cleared, canceled))
}

/// 把攒下的行写进目标库，然后提交。返回写成功的行数。
async fn flush(
    app: &tauri::AppHandle,
    dst: &(String, Arc<EngineHandle>),
    target: &str,
    plan: &TransferPlan,
    rows: &mut Vec<Vec<Option<String>>>,
    transfer_id: u64,
) -> Result<usize, String> {
    let batch = std::mem::take(rows);
    let mut done = 0usize;
    for chunk in batch.chunks(INSERT_ALL_ROWS) {
        let sql = insert_sql_all(target, plan, chunk).expect("chunk 非空");
        match call(dst.1.clone(), "exec", vec![sql], T_EXEC).await {
            Ok(_) => done += chunk.len(),
            Err(batch_err) => {
                if write_outcome(&batch_err) == WriteOutcome::Unknown {
                    return Err(uncertain_write("批量写入", &batch_err));
                }
                // 只有数据库明确拒绝整条语句时，才逐行重放用于定位坏行。
                let mut hit: Option<(usize, String)> = None;
                for row in chunk {
                    let one = insert_sql(target, plan, row);
                    match call(dst.1.clone(), "exec", vec![one], T_EXEC).await {
                        Ok(_) => done += 1,
                        Err(e) => {
                            if write_outcome(&e) == WriteOutcome::Unknown {
                                return Err(uncertain_write("逐行写入", &e));
                            }
                            hit = Some((done + 1, e));
                            break;
                        }
                    }
                }
                if let Some((line_no, e)) = hit {
                    let _ = app.emit(
                        "db:transfer-progress",
                        serde_json::json!({ "rows": done, "failed": true, "transferId": transfer_id }),
                    );
                    return Err(contextual_error(&format!("第 {line_no} 行写入失败"), &e));
                }
                // 逐行全成、批量失败 ⇒ 这条 `INSERT ALL` 本身不被支持（版本限制/语句过长），
                // 数据已经按行写进去了。降级继续，不能让功能因此不可用。
                let _ = batch_err;
            }
        }
    }
    call(dst.1.clone(), "commit", vec![], T_EXEC)
        .await
        .map_err(|e| uncertain_commit(&e))?;
    let _ = app.emit(
        "db:transfer-progress",
        serde_json::json!({ "rows": done, "transferId": transfer_id }),
    );
    Ok(done)
}

async fn open(
    app: &tauri::AppHandle,
    st: &AppState,
    cfg: &crate::config::AppConfig,
    ep: &Endpoint,
    auto_commit: bool,
) -> Result<(String, Arc<EngineHandle>), String> {
    let conn = find_conn(cfg, &ep.id)?;
    let engine = EngineKind::parse(&conn.engine);
    // 名字要能进 SQL：owner 走 schema 校验，表名同字符集
    for v in [&ep.owner, &ep.table] {
        if !valid_schema(v.trim()) {
            return Err(format!("名字不合法：{v}"));
        }
    }
    let kind = format!("transfer{}", SEQ.fetch_add(1, Ordering::Relaxed));
    open_temp_session_tx(app, st, cfg, &conn, engine, &kind, auto_commit)
        .await
        .ok_or_else(|| format!("开不了搬运用的会话（{} 没连上或口令失效）", ep.id))
}

/// 读一侧的 `(列名, 类型)`。
async fn read_columns(
    app: &tauri::AppHandle,
    st: &AppState,
    cfg: &crate::config::AppConfig,
    ep: &Endpoint,
) -> Result<Vec<(String, String)>, String> {
    let (key, bridge) = open(app, st, cfg, ep, true).await?;
    let sql = format!(
        "select column_name, data_type from all_tab_columns \
         where owner = {} and table_name = {} order by column_id",
        literal(Some(ep.owner.trim()), "VARCHAR2"),
        literal(Some(ep.table.trim()), "VARCHAR2")
    );
    let out = call(
        bridge.clone(),
        "exec",
        vec![sql, "4000".into(), "60".into()],
        T_EXEC,
    )
    .await;
    drop_bridge(st, &key);
    let body = out?;
    let rows = crate::db_struct::body_rows(&body)?;
    if rows.is_empty() {
        return Err(format!(
            "{}.{} 在库里不存在（或者是当前账号看不到的对象）",
            ep.owner, ep.table
        ));
    }
    Ok(rows
        .iter()
        .filter_map(|r| {
            let name = r.first()?.clone()?;
            let ty = r.get(1).and_then(|v| v.clone()).unwrap_or_default();
            Some((name.trim().to_string(), ty.trim().to_string()))
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancel_is_registered_before_work_and_missing_id_is_rejected() {
        let cancels = Mutex::new(HashMap::new());
        assert!(!request_cancel(&cancels, 41));
        let flag = register_cancel(&cancels, 41);
        assert!(!flag.load(Ordering::SeqCst));
        assert!(request_cancel(&cancels, 41));
        assert!(flag.load(Ordering::SeqCst));
        assert!(!request_cancel(&cancels, 42));
    }

    fn cols(v: &[(&str, &str)]) -> Vec<(String, String)> {
        v.iter()
            .map(|(a, b)| (a.to_string(), b.to_string()))
            .collect()
    }

    #[test]
    fn 按列名配对_源独有进_skipped_目标独有进_extra() {
        let src = cols(&[("ID", "NUMBER"), ("NAME", "VARCHAR2"), ("MEMO", "VARCHAR2")]);
        let dst = cols(&[("name", "VARCHAR2"), ("ID", "NUMBER"), ("OLD", "DATE")]);
        let p = plan_pairs(&src, &dst);
        // 顺序跟源表：插入语句的列序稳定，出问题好对照
        assert_eq!(
            p.pairs.iter().map(|c| c.from.as_str()).collect::<Vec<_>>(),
            vec!["ID", "NAME"]
        );
        // 目标列名大小写不同也要配上，但写回去用目标的写法
        assert_eq!(p.pairs[1].to, "name");
        assert_eq!(p.skipped, vec!["MEMO".to_string()]);
        assert_eq!(p.extra, vec!["OLD".to_string()]);
    }

    #[test]
    fn lob_列被点名_用来挡住整次搬运() {
        let src = cols(&[("ID", "NUMBER"), ("ATTACH", "BLOB"), ("NOTE", "CLOB")]);
        let dst = cols(&[("ID", "NUMBER"), ("ATTACH", "BLOB"), ("NOTE", "CLOB")]);
        let p = plan_pairs(&src, &dst);
        assert_eq!(p.lobs, vec!["ATTACH".to_string(), "NOTE".to_string()]);
    }

    #[test]
    fn insert_按目标类型写字面量_空值写_null() {
        let p = TransferPlan {
            pairs: vec![
                ColumnPair {
                    from: "ID".into(),
                    to: "ID".into(),
                    ty: "NUMBER".into(),
                },
                ColumnPair {
                    from: "MAKEDATE".into(),
                    to: "MAKEDATE".into(),
                    ty: "DATE".into(),
                },
                ColumnPair {
                    from: "MEMO".into(),
                    to: "MEMO".into(),
                    ty: "VARCHAR2".into(),
                },
            ],
            skipped: vec![],
            extra: vec![],
            lobs: vec![],
        };
        let sql = insert_sql(
            "\"NC65\".\"BD_MATERIAL\"",
            &p,
            &[Some("7".into()), Some("2026-11-08 10:00:00".into()), None],
        );
        assert_eq!(
            sql,
            "insert into \"NC65\".\"BD_MATERIAL\" (\"ID\", \"MAKEDATE\", \"MEMO\") values \
             (7, to_date('2026-11-08 10:00:00', 'YYYY-MM-DD HH24:MI:SS'), null)"
        );
    }

    /// 批量拼装：一条 `INSERT ALL` 装多行，中间不能有分号。
    /// 🔴 桥的 `exec` 只执行一条语句——中间多个分号会让后面的行被静默丢掉。
    #[test]
    fn 批量拼装是一条_insert_all() {
        let p = TransferPlan {
            pairs: vec![
                ColumnPair {
                    from: "ID".into(),
                    to: "ID".into(),
                    ty: "NUMBER".into(),
                },
                ColumnPair {
                    from: "MEMO".into(),
                    to: "MEMO".into(),
                    ty: "VARCHAR2".into(),
                },
            ],
            skipped: vec![],
            extra: vec![],
            lobs: vec![],
        };
        let sql = insert_sql_all(
            "\"NC65\".\"BD_MATERIAL\"",
            &p,
            &[
                vec![Some("1".into()), Some("甲".into())],
                vec![Some("2".into()), None],
            ],
        )
        .expect("非空行必须拼得出来");
        assert_eq!(
            sql,
            "insert all into \"NC65\".\"BD_MATERIAL\" (\"ID\", \"MEMO\") values (1, '甲') \
             into \"NC65\".\"BD_MATERIAL\" (\"ID\", \"MEMO\") values (2, null) select 1 from dual"
        );
        assert!(!sql.contains(';'), "语句中间不能有分号：{sql}");
    }

    #[test]
    fn 空批次不拼出没有_into_的语句() {
        let p = TransferPlan {
            pairs: vec![ColumnPair {
                from: "ID".into(),
                to: "ID".into(),
                ty: "NUMBER".into(),
            }],
            skipped: vec![],
            extra: vec![],
            lobs: vec![],
        };
        assert_eq!(insert_sql_all("T", &p, &[]), None);
    }

    #[test]
    fn 过滤条件挡分号与_dml_开头() {
        assert!(check_filter("code like 'A%'").is_ok());
        assert!(check_filter("rownum <= 10").is_ok());
        assert!(check_filter("1=1; delete from t").is_err());
        assert!(check_filter("delete from t").is_err());
        assert!(check_filter("  DELETE from t").is_err());
    }

    fn ep(id: &str, owner: &str, table: &str) -> Endpoint {
        Endpoint {
            id: id.into(),
            owner: owner.into(),
            table: table.into(),
        }
    }

    #[test]
    fn 源和目标是同一张表时必须拒绝() {
        // 大小写与首尾空白不算区别：Oracle 侧本来就是无引号即大写。
        assert!(reject_self_transfer(
            &ep("c1", "nc65", "bd_material"),
            &ep("c1", " NC65 ", "BD_MATERIAL")
        )
        .is_err());
        // 同连接不同表、或同表不同连接都是合法搬运。
        assert!(reject_self_transfer(
            &ep("c1", "NC65", "BD_MATERIAL"),
            &ep("c1", "NC65", "BD_MATERIAL_BAK")
        )
        .is_ok());
        assert!(reject_self_transfer(
            &ep("c1", "NC65", "BD_MATERIAL"),
            &ep("c2", "NC65", "BD_MATERIAL")
        )
        .is_ok());
        // 不同 schema 的同名表也算不同目标。
        assert!(reject_self_transfer(
            &ep("c1", "NC65", "BD_MATERIAL"),
            &ep("c1", "NC66", "BD_MATERIAL")
        )
        .is_ok());
    }
}
