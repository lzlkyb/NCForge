//! CSV / TSV 导入到表（B3）。
//!
//! **为什么插数据在后端做**：一是往返次数（前端一条一条 `db_exec` 要 N 次 IPC），
//! 二是**事务边界**——导入必须能整批回滚/提交，而这件事绝不能牵动 primary 会话里
//! 用户自己的未提交改动。所以每次导入都开一条独立会话（`autoCommit=false`），
//! 导完提交、断开，用户那边的黄条不受影响。
//!
//! **为什么不绑定参数**：两条引擎的 `exec` 都只收一条现成的 SQL 文本（`BindParameters`
//! 只有 JVM 桥内部有，而且没有对外开放的命令）。所以值要拼成 SQL 字面量——复用
//! [`crate::sql_export::literal`]，与「导出 INSERT」同一个实现，日期/数字/RAW 的写法
//! 才不会两边不一致。
//!
//! 文件解析在前端（csv/tsv/json 是文本）或 [`crate::xlsx_read`]（xlsx 是 zip，必须有后端
//! 解压），这里只收**已解析成字符串矩阵**的行——后端不再关心源文件的格式。

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::commands::db_cmds::{
    bridge_for, call, connect_args, drop_bridge, find_conn, prop_password_ready, PROBE_CONF,
    T_CONNECT,
};
use crate::commands::db_write_safety::{
    public_uncertain_commit, uncertain_commit, uncertain_rollback, uncertain_write, write_outcome,
    WriteOutcome,
};
use crate::sql_export::literal_fmt;
use crate::state::AppState;

/// 失败行最多回这么多条：坏文件可能每一行都错，几百条报文已经够定位问题了。
const MAX_FAILS: usize = 200;
/// 单批最多多少行。前端按这个切批，批太大一条命令里全是拼接的 SQL。
const MAX_BATCH: usize = 1000;
/// 一条 `INSERT ALL` 里拼多少行。
///
/// 🔴 为什么要批量：原来是**每行一次 `exec` 往返**（拼 SQL → 线程跳转 → Oracle 往返）。
/// 同城 1~2 ms/次 ⇒ 1000 行 2~4 秒，跨机房 10 ms/次 ⇒ 1000 行十几秒。
///
/// 🔴 为什么是 `INSERT ALL` 而不是「多值 VALUES」：Oracle 要到 23c 才支持
/// `VALUES (...), (...)`，现场绝大多数是 11g/12g/19c。`INSERT ALL ... SELECT 1 FROM DUAL`
/// 全版本可用，且仍是**一条语句**，语句级原子性让「整批要么全进要么全不进」的语义不变。
///
/// 100 行而不是 1000：语句越长解析成本越高，部分版本几百行后会报 ORA-00913；
/// 100 行已能拿到两个数量级的往返收益，余量留给列数特别宽的表。
const INSERT_ALL_ROWS: usize = 100;
/// 会话名序号，避免两次导入撞同一个临时会话。
static SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportCol {
    pub name: String,
    /// 目标列类型（`VARCHAR2` / `NUMBER` / `DATE`…）。空 = 按字符串处理。
    pub ty: Option<String>,
    /// 日期列的解析格式预设键（见 [`crate::sql_export::preset_fmt`]）。
    /// `None` = 只认 ISO 口径；未知键同样退回 ISO，绝不把前端串拼进 SQL。
    pub date_format: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportReq {
    pub id: String,
    pub table: String,
    pub columns: Vec<ImportCol>,
    /// 与 `columns` 等长；`null` = 该格留空（Oracle 里也就是 NULL）。
    pub rows: Vec<Vec<Option<String>>>,
    /// 这批第一行在文件里的行号（1 起，含表头），用于把失败定位回文件。
    pub start_line: Option<usize>,
    /// `true` = 坏行跳过、其余照插；`false`（默认）= 遇到第一处错误整批回滚。
    pub skip_errors: Option<bool>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportFail {
    /// 文件里的行号（1 起）。
    pub line: usize,
    pub error: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportOut {
    pub inserted: usize,
    pub failed: Vec<ImportFail>,
    /// 失败条数超过 [`MAX_FAILS`] 被截断时为 `true`。
    pub truncated: bool,
    pub committed: bool,
    pub ms: u64,
}

/// 记一条失败行。超过 [`MAX_FAILS`] 之后只置截断标记——坏文件可能每一行都错。
fn note_fail(failed: &mut Vec<ImportFail>, truncated: &mut bool, line: usize, error: String) {
    if failed.len() < MAX_FAILS {
        failed.push(ImportFail { line, error });
    } else {
        *truncated = true;
    }
}

/// 标识符加双引号：表里存的就是大写，加引号是大小写敏感的，正好对得上；
/// 内部的双引号按 SQL 规则翻倍，列名再怪也不会把语句拼坏。
fn ident(raw: &str) -> String {
    format!("\"{}\"", raw.trim().replace('"', "\"\""))
}

/// `OWNER.TABLE` 逐段加引号：整串加引号会被 Oracle 当成一个带点的表名，
/// 目标表在非默认 schema 时导入直接报「表不存在」。
fn ident_path(raw: &str) -> String {
    raw.split('.').map(ident).collect::<Vec<_>>().join(".")
}

/// 一行的 `values (...)` 部分。单行预览与批量拼装共用，保证两处的字面量规则一致。
fn values_of(columns: &[ImportCol], row: &[Option<String>]) -> String {
    columns
        .iter()
        .enumerate()
        .map(|(i, c)| {
            let raw = row.get(i).and_then(|v| v.as_deref());
            // 空串在 Oracle 里本来就等于 NULL，这里显式写 null，避免 `''` 让人误以为存了空串
            match raw {
                Some(s) if !s.is_empty() => literal_fmt(
                    Some(s),
                    c.ty.as_deref().unwrap_or(""),
                    c.date_format.as_deref(),
                ),
                _ => "null".to_string(),
            }
        })
        .collect::<Vec<_>>()
        .join(", ")
}

/// 一批 insert 的 SQL 预览（单测与错误信息用）。
pub fn build_insert(table: &str, columns: &[ImportCol], row: &[Option<String>]) -> String {
    let cols: Vec<String> = columns.iter().map(|c| ident(&c.name)).collect();
    format!(
        "insert into {} ({}) values ({})",
        ident_path(table),
        cols.join(", "),
        values_of(columns, row)
    )
}

/// 把一批行拼成一条 `INSERT ALL`。空切片返回 `None`（不该拼出没有 INTO 的语句）。
///
/// ```sql
/// insert all
///   into "T" ("A", "B") values (1, 'x')
///   into "T" ("A", "B") values (2, 'y')
/// select 1 from dual
/// ```
pub fn build_insert_all(
    table: &str,
    columns: &[ImportCol],
    rows: &[Vec<Option<String>>],
) -> Option<String> {
    if rows.is_empty() {
        return None;
    }
    let target = ident_path(table);
    let cols: Vec<String> = columns.iter().map(|c| ident(&c.name)).collect();
    let cols = cols.join(", ");
    let mut sql = String::from("insert all");
    for row in rows {
        // 每个 INTO 子句之间不能有分号，分号只属于整条语句的结束（这里刻意不加）。
        sql.push_str(&format!(
            " into {target} ({cols}) values ({})",
            values_of(columns, row)
        ));
    }
    sql.push_str(" select 1 from dual");
    Some(sql)
}

#[tauri::command]
pub async fn db_import_rows(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    req: ImportReq,
) -> Result<ImportOut, String> {
    let st = state.inner().clone();
    let t0 = Instant::now();
    let table = req.table.trim().to_string();
    if table.is_empty() {
        return Err("没有指定目标表".to_string());
    }
    if req.columns.is_empty() {
        return Err("没有选择要写入的列".to_string());
    }
    if req.rows.is_empty() {
        return Ok(ImportOut {
            inserted: 0,
            failed: Vec::new(),
            truncated: false,
            committed: true,
            ms: 0,
        });
    }
    // 多拦一道：每行长度必须与列数一致，否则是前端映射写错了，不能悄悄少插几列
    if let Some((i, r)) = req
        .rows
        .iter()
        .enumerate()
        .find(|(_, r)| r.len() != req.columns.len())
    {
        return Err(format!(
            "第 {} 行的字段数（{}）与列数（{}）不一致，导入前请重新核对列映射",
            i + 1,
            r.len(),
            req.columns.len()
        ));
    }
    let rows = if req.rows.len() > MAX_BATCH {
        return Err(format!(
            "一次最多导入 {MAX_BATCH} 行（收到 {}），请分批",
            req.rows.len()
        ));
    } else {
        req.rows
    };
    let skip_errors = req.skip_errors.unwrap_or(false);
    let start = req.start_line.unwrap_or(1);

    let cfg = st.config.read().await.clone();
    let mut conn = find_conn(&cfg, &req.id)?;
    let engine = crate::db_engine::EngineKind::parse(&conn.engine);
    if engine != crate::db_engine::EngineKind::Java && conn.source == "prop" {
        prop_password_ready(&app, &st, &cfg, &mut conn, None, PROBE_CONF).await?;
    }

    // 写操作：autoCommit=false，自己管事务；跑完断开，不留未提交状态。
    // 目标表名不带 schema 时按「当前生效 schema」解析（用户切过就跟随，别悄悄回到配置值）。
    let (cmd, args) = connect_args(
        &cfg,
        &super::db_cmds::conn_with_runtime_schema(&st, &conn),
        None,
        false,
        engine,
    )?;
    let key = format!(
        "__import:{}:{}",
        conn.id,
        SEQ.fetch_add(1, Ordering::Relaxed)
    );
    let bridge = bridge_for(&app, &st, &cfg, &key, engine, &conn.id)
        .map_err(|e| format!("开不了导入用的独立会话：{e}"))?;
    if let Err(e) = call(bridge.clone(), cmd, args, T_CONNECT).await {
        drop_bridge(&st, &key);
        return Err(format!("导入会话连不上：{e}"));
    }

    let mut inserted = 0usize;
    let mut failed: Vec<ImportFail> = Vec::new();
    let mut truncated = false;
    let mut aborted = false;

    // 按块走 `INSERT ALL`；整块失败才回退逐行，把「文件第几行、错在哪」还回来。
    let mut at = 0usize;
    while at < rows.len() {
        let end = (at + INSERT_ALL_ROWS).min(rows.len());
        let chunk = &rows[at..end];
        let sql = build_insert_all(&table, &req.columns, chunk).expect("chunk 非空");
        match call(bridge.clone(), "exec", vec![sql], Duration::from_secs(120)).await {
            Ok(_) => {
                inserted += chunk.len();
                at = end;
            }
            Err(batch_err) => {
                if write_outcome(&batch_err) == WriteOutcome::Unknown {
                    drop_bridge(&st, &key);
                    return Err(uncertain_write("批量写入", &batch_err));
                }
                // 只有数据库明确拒绝整条语句时，才逐行重放用于定位坏行。
                let failed_before = failed.len();
                let mut ok_in_chunk = 0usize;
                for (k, row) in chunk.iter().enumerate() {
                    let one = build_insert(&table, &req.columns, row);
                    match call(bridge.clone(), "exec", vec![one], Duration::from_secs(120)).await {
                        Ok(_) => {
                            inserted += 1;
                            ok_in_chunk += 1;
                        }
                        Err(e) => {
                            if write_outcome(&e) == WriteOutcome::Unknown {
                                drop_bridge(&st, &key);
                                return Err(uncertain_write("逐行写入", &e));
                            }
                            note_fail(&mut failed, &mut truncated, start + at + k, e);
                            if !skip_errors {
                                aborted = true;
                                break;
                            }
                        }
                    }
                }
                if aborted {
                    break;
                }
                // 整块一行都没成 ⇒ 不是「某几行数据坏」而是语句本身有问题（表不存在、
                // 无权限、列类型全不匹配）。逐行错误只是同一问题的回声，留一条批量错误
                // 原文更可读，也免得把 MAX_FAILS 名额喂给噪音。
                if ok_in_chunk == 0 && failed.len() > failed_before {
                    failed.truncate(failed_before);
                    note_fail(&mut failed, &mut truncated, start + at, batch_err);
                }
                at = end;
            }
        }
    }

    // 出事就整批回滚：导入最怕「一半进去了、一半没进去」，用户还以为导成功了
    let committed = if aborted || (!skip_errors && !failed.is_empty()) {
        let original = failed
            .first()
            .map(|f| f.error.as_str())
            .unwrap_or("导入写入失败");
        match call(bridge.clone(), "rollback", vec![], Duration::from_secs(60)).await {
            Ok(_) => {
                inserted = 0;
                false
            }
            Err(rollback_err) => {
                drop_bridge(&st, &key);
                return Err(uncertain_rollback(original, &rollback_err));
            }
        }
    } else {
        match call(bridge.clone(), "commit", vec![], Duration::from_secs(120)).await {
            Ok(_) => true,
            Err(e) => {
                drop_bridge(&st, &key);
                return Err(public_uncertain_commit(&uncertain_commit(&e)));
            }
        }
    };

    drop_bridge(&st, &key);
    Ok(ImportOut {
        inserted,
        failed,
        truncated,
        committed,
        ms: t0.elapsed().as_millis() as u64,
    })
}

/// 一张工作表读出来的样子（行优先的纯文本矩阵，第一行通常就是表头）。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxSheetOut {
    /// 工作表显示名，界面上要告诉用户"读的是哪张表"（多 sheet 的文件很常见）。
    pub sheet: String,
    pub rows: Vec<Vec<String>>,
}

/// 从 IPC 载荷里取文件字节。
///
/// 正路是裸载荷（`InvokeBody::Raw`）。`Json` 分支是兜底：万一某个平台/版本上二进制
/// 载荷被序列化成 `{ bytes: [...] }`，这里还能读下去，总比在导入窗口里给一句
/// 「需要把文件字节作为原始载荷传入」让用户无路可走强。
fn payload_bytes(body: &tauri::ipc::InvokeBody) -> Result<Vec<u8>, String> {
    match body {
        tauri::ipc::InvokeBody::Raw(bytes) => Ok(bytes.clone()),
        tauri::ipc::InvokeBody::Json(value) => {
            let list = value
                .get("bytes")
                .and_then(|b| b.as_array())
                .ok_or("读取 XLSX 需要把文件字节作为原始载荷传入")?;
            list.iter()
                .map(|v| {
                    v.as_u64()
                        .filter(|n| *n <= u8::MAX as u64)
                        .map(|n| n as u8)
                        .ok_or_else(|| "文件字节里有非法数值".to_string())
                })
                .collect()
        }
    }
}

/// 读前端选中的 XLSX，返回文本矩阵。
///
/// **字节走 IPC 裸载荷**（`invoke(cmd, uint8Array)`），不走 `{ bytes: [...] }`：一个 5MB 的
/// 表按 JSON 数字数组要编出几千万个字符，编码和解析都在白等，而裸载荷是一次内存拷贝。
/// 代价是命令不能带别的参数，所以行数上限用 [`crate::xlsx_read::MAX_ROWS`] 而不是入参。
///
/// 解析放 `spawn_blocking`：zip 解压 + 扫描是纯 CPU 活，几百毫秒到几秒，钉在异步运行时
/// 的 worker 上会连带拖慢同一时刻的数据库命令。
#[tauri::command]
pub async fn db_xlsx_read(request: tauri::ipc::Request<'_>) -> Result<XlsxSheetOut, String> {
    let bytes = payload_bytes(request.body())?;
    tauri::async_runtime::spawn_blocking(move || {
        let sheet = crate::xlsx_read::read_xlsx_from(
            std::io::Cursor::new(bytes),
            crate::xlsx_read::MAX_ROWS,
        )?;
        Ok(XlsxSheetOut {
            sheet: sheet.sheet,
            rows: sheet.rows,
        })
    })
    .await
    .map_err(|e| format!("读取 XLSX 的后台任务失败：{e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cols() -> Vec<ImportCol> {
        vec![
            ImportCol {
                name: "ID".into(),
                ty: Some("NUMBER".into()),
                date_format: None,
            },
            ImportCol {
                name: "NAME".into(),
                ty: Some("VARCHAR2".into()),
                date_format: None,
            },
            ImportCol {
                name: "MAKEDATE".into(),
                ty: Some("DATE".into()),
                date_format: None,
            },
        ]
    }

    #[test]
    fn 日期列按指定格式解析() {
        let mut c = cols();
        c[2].date_format = Some("slash".into());
        let sql = build_insert(
            "T",
            &c,
            &[
                Some("1".into()),
                Some("x".into()),
                Some("2026/11/17".into()),
            ],
        );
        assert!(sql.contains("to_date('2026/11/17', 'YYYY/MM/DD')"), "{sql}");
    }

    #[test]
    fn 不认识的日期格式键退回_iso口径() {
        // 前端传什么都行，但它只能从白名单里挑；认不出就当没指定
        let mut c = cols();
        c[2].date_format = Some("yyyy/mm/dd'; --".into());
        let sql = build_insert(
            "T",
            &c,
            &[
                Some("1".into()),
                Some("x".into()),
                Some("2026-11-17".into()),
            ],
        );
        assert!(sql.contains("to_date('2026-11-17', 'YYYY-MM-DD')"), "{sql}");
    }

    #[test]
    fn 标识符加引号并转义内部引号() {
        assert_eq!(ident("bd_material"), "\"bd_material\"");
        assert_eq!(ident("  BD_MATERIAL "), "\"BD_MATERIAL\"");
        // 列名里带引号也不能把语句拼断
        assert_eq!(ident("A\"B"), "\"A\"\"B\"");
    }

    #[test]
    fn 库名与表名逐段加引号() {
        assert_eq!(ident_path("BD_MATERIAL"), "\"BD_MATERIAL\"");
        assert_eq!(
            ident_path("AIER633.BD_MATERIAL"),
            "\"AIER633\".\"BD_MATERIAL\""
        );
        let sql = build_insert("AIER633.T", &cols(), &[Some("1".into()), None, None]);
        assert!(sql.starts_with("insert into \"AIER633\".\"T\""), "{sql}");
    }

    #[test]
    fn 按列类型写字面量_空值写_null() {
        let sql = build_insert(
            "T",
            &cols(),
            &[
                Some("12".into()),
                Some("O'Brien".into()),
                Some("2026-10-31 10:00:00".into()),
            ],
        );
        assert_eq!(
            sql,
            "insert into \"T\" (\"ID\", \"NAME\", \"MAKEDATE\") values (12, 'O''Brien', \
             to_date('2026-10-31 10:00:00', 'YYYY-MM-DD HH24:MI:SS'))"
        );
    }

    #[test]
    fn 空串与缺列都写_null() {
        // 空串在 Oracle 里就是 NULL；写成 '' 会让人以为存了空串
        let sql = build_insert("T", &cols(), &[Some("1".into()), Some("".into()), None]);
        assert!(sql.ends_with("values (1, null, null)"), "{sql}");
    }

    /// 批量拼装：一条 `INSERT ALL` 装多行。
    /// 🔴 中间**不能有分号**——桥的 `exec` 只执行一条语句，多一个分号就等于后面的行
    /// 全被丢掉，表现为「导入说成功、库里只有第一行」，最难查。
    #[test]
    fn 批量拼装是一条_insert_all() {
        let sql = build_insert_all(
            "AIER633.T",
            &cols(),
            &[
                vec![Some("1".into()), Some("甲".into()), None],
                vec![Some("2".into()), Some("乙".into()), None],
            ],
        )
        .expect("非空行必须拼得出来");
        assert!(sql.starts_with("insert all "), "{sql}");
        assert_eq!(sql.matches(" into ").count(), 2, "{sql}");
        assert!(sql.ends_with(" select 1 from dual"), "{sql}");
        assert!(!sql.contains(';'), "语句中间不能有分号：{sql}");
        // 两行的值都要在，别只拼了第一行
        assert!(
            sql.contains("(1, '甲', null)") && sql.contains("(2, '乙', null)"),
            "{sql}"
        );
    }

    #[test]
    fn 空批次不拼出没有_into_的语句() {
        assert_eq!(build_insert_all("T", &cols(), &[]), None);
    }

    #[test]
    fn 数字列收到非数字时退回带引号() {
        // 宁可让 Oracle 报类型错（用户能看见是哪一行），也不要拼出 `values (abc, …)` 这种语法错误
        let sql = build_insert("T", &cols(), &[Some("abc".into()), Some("x".into()), None]);
        assert!(sql.contains("values ('abc', 'x', null)"), "{sql}");
    }

    #[test]
    fn 裸载荷直接取字节_对象载荷也能兜底() {
        let raw = payload_bytes(&tauri::ipc::InvokeBody::Raw(vec![1, 2, 3])).unwrap();
        assert_eq!(raw, vec![1, 2, 3]);
        let json = payload_bytes(&tauri::ipc::InvokeBody::Json(
            serde_json::json!({ "bytes": [80, 75, 3, 4] }),
        ))
        .unwrap();
        assert_eq!(json, vec![80, 75, 3, 4]);
    }

    #[test]
    fn 载荷形状不对时报错而不是给空表() {
        // 空表会让界面说「文件里没有数据」，把前端接错伪装成文件问题
        let e = payload_bytes(&tauri::ipc::InvokeBody::Json(serde_json::json!({ "x": 1 })))
            .unwrap_err();
        assert!(e.contains("原始载荷"), "{e}");
        let e = payload_bytes(&tauri::ipc::InvokeBody::Json(
            serde_json::json!({ "bytes": [1, 300] }),
        ))
        .unwrap_err();
        assert!(e.contains("非法数值"), "{e}");
    }
}
