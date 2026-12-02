//! 纯 Rust 引擎（`oracledb`）真库冒烟。
//!
//! **默认不跑**（`#[ignore]`）：要一台能连到 NC 数据库的机器（公司内网 + VPN）。
//!
//! ```bash
//! NC_RUST_URL='jdbc:oracle:thin:@10.200.22.144:1521/aier260824' \
//! NC_RUST_USER=aier633 NC_RUST_PASS=aier633 \
//!   cargo test --test db_rust_live -- --ignored --nocapture
//! ```
//!
//! 为什么要有这个文件：`db_rust.rs` 里的单测只能验证 SQL 分类、类型映射这些纯函数；
//! **能不能连上那台 19c、值取出来跟 JVM 桥是不是同一个样子、元数据命令的 SQL 有没有写错**，
//! 只有真库能回答。这里是 `RustEngine` 对外命令集的一次性全量核对，全部只读。

use std::time::Duration;

use nc_forge::db_rust::RustEngine;
use serde_json::Value;

fn env_or(key: &str, default: &str) -> String {
    std::env::var(key).unwrap_or_else(|_| default.to_string())
}

fn url() -> String {
    env_or(
        "NC_RUST_URL",
        "jdbc:oracle:thin:@10.200.22.144:1521/aier260824",
    )
}

fn user() -> String {
    env_or("NC_RUST_USER", "aier633")
}

fn pass() -> String {
    env_or("NC_RUST_PASS", "aier633")
}

fn call(e: &RustEngine, cmd: &str, args: &[&str]) -> Value {
    match e.call_blocking(cmd, args, Duration::from_secs(60)) {
        Ok(v) => v,
        Err(err) => panic!("命令 {cmd} 失败：[{}] {}", err.code, err.message),
    }
}

#[test]
#[ignore = "要连真实数据库"]
fn bound_query_can_page_by_result_id() {
    let e = RustEngine::new();
    call(&e, "connect", &[&url(), &user(), &pass(), "false"]);
    let sql = "select level + :1 from dual connect by level <= :2";
    let first = call(
        &e,
        "execBoundResult",
        &[sql, "1", "10", "bound", "number", "10", "number", "3"],
    );
    assert_eq!(first["rows"][0][0], "11");
    assert_eq!(first["hasMore"], true);
    let next = call(&e, "more", &["1", "bound"]);
    assert_eq!(next["rows"][0][0], "12");
    call(&e, "disconnect", &[]);
}

#[test]
#[ignore = "要连真实数据库"]
fn named_results_fetch_independently_and_close_only_the_selected_result() {
    let e = RustEngine::new();
    call(&e, "connect", &[&url(), &user(), &pass(), "false"]);
    let sql_a = "select level as a from dual connect by level <= 7";
    let sql_b = "select level + 100 as b from dual connect by level <= 7";
    assert_eq!(call(&e, "exec", &[sql_a, "2", "30"])["hasMore"], true);
    assert_eq!(
        call(&e, "exec", &[sql_a, "2", "30", "false", "a"])["hasMore"],
        true
    );
    assert_eq!(
        call(&e, "exec", &[sql_b, "2", "30", "false", "b"])["hasMore"],
        true
    );
    let a = call(&e, "more", &["2", "a"]);
    let b = call(&e, "more", &["2", "b"]);
    assert_eq!(a["rows"][0][0].as_str(), Some("3"));
    assert_eq!(b["rows"][0][0].as_str(), Some("103"));
    assert_eq!(call(&e, "more", &["2"])["rows"][0][0].as_str(), Some("3"));
    assert_eq!(call(&e, "closeResult", &["a"])["closed"], true);
    assert_eq!(
        e.call_blocking("more", &["2", "a"], Duration::from_secs(30))
            .unwrap_err()
            .code,
        "cursor-closed"
    );
    assert_eq!(
        call(&e, "more", &["2", "b"])["rows"][0][0].as_str(),
        Some("105")
    );
    call(&e, "disconnect", &[]);
    assert_eq!(
        e.call_blocking("more", &["2", "b"], Duration::from_secs(30))
            .unwrap_err()
            .code,
        "cursor-closed"
    );
}

#[test]
#[ignore = "要连真实数据库"]
fn 表页大结果集留游标后重查同一_sql_不能打坏连接() {
    let e = RustEngine::new();
    call(&e, "connect", &[&url(), &user(), &pass(), "false"]);
    // 必须用「行宽大」的真实表：窄表单列（`select level from dual connect by …`）
    // 即使取 201 行也会被驱动一次取完，流上没有残余，测不出问题。
    // `uapbd_log_h` 是 NC 标准日志表，62 列，201 行就会留下真实的分页游标。
    let sql = "select * from uapbd_log_h";
    let first = call(&e, "exec", &[sql, "201", "60"]);
    assert_eq!(first["hasMore"], true, "要留一个没取完的游标才测得到");
    assert_eq!(first["rowCount"], 201);

    // 同一条 SQL 再执行。以前会命中语句缓存里那条「还挂着未关闭游标」的 slot：
    // clone 出来的语句带着旧 cursor_id，驱动直接走 REEXECUTE_AND_FETCH，
    // 服务端按旧游标回预取行，客户端把残留字节当消息头读，
    // 报 `unknown TTC message type <随机值> at packet 1, offset …`，
    // 而且这条连接从此永久错位（之后每条语句都炸）。
    // 真实症状：打开一张大表的数据页，几秒后提示「数据库会话已断开」。
    let again = call(&e, "exec", &[sql, "201", "60"]);
    assert_eq!(again["kind"], "rows");
    assert_eq!(again["rowCount"], 201);

    // 连接必须还能用：错位是永久性的，probe 活着才算真修好
    assert_eq!(call(&e, "probe", &[])["alive"], true);
    call(&e, "disconnect", &[]);
}

#[test]
#[ignore = "要连真实数据库"]
fn 流错位对齐之后会话仍然可用() {
    let e = RustEngine::new();
    call(&e, "connect", &[&url(), &user(), &pass(), "false"]);
    // 留一个没取完的游标，再发 RESET 对齐：服务端会在重置标记之后补一个
    // ORA-01013（「用户请求取消当前的操作」）的响应，必须一并读掉。只读到标记
    // 就停的话，这个包会留给下一条语句 —— 下一条先报 01013，然后二次错位。
    let sql = "select * from uapbd_log_h";
    assert_eq!(call(&e, "exec", &[sql, "201", "60"])["rowCount"], 201);
    assert_eq!(call(&e, "resync", &[])["resynced"], true);
    assert_eq!(call(&e, "probe", &[])["alive"], true);
    // 连跑三次：对齐时整张语句缓存被作废（补丁七），第一次是重新 parse 建 slot，
    // 第二、三次走「命中缓存 → 归还」——这一步专门防 `return_statement` 的作废校验
    // 误伤正常路径（校验写错会把语句永久丢掉或把同一 slot 注册两次）。
    for _ in 0..3 {
        assert_eq!(call(&e, "exec", &[sql, "201", "60"])["rowCount"], 201);
    }

    // 空闲状态下也要能对齐：这时服务端没有半截响应可丢，只能靠短超时收尾，
    // 不能把「没有后续包」当成失败。
    assert_eq!(call(&e, "resync", &[])["resynced"], true);
    assert_eq!(call(&e, "probe", &[])["alive"], true);
    call(&e, "disconnect", &[]);
}

#[test]
#[ignore = "要连真实数据库"]
fn probe_preserves_open_result_cursor() {
    let e = RustEngine::new();
    call(&e, "connect", &[&url(), &user(), &pass(), "false"]);
    let first = call(
        &e,
        "exec",
        &["select level from dual connect by level <= 5", "2", "30"],
    );
    assert_eq!(first["hasMore"], true);
    for _ in 0..3 {
        assert_eq!(call(&e, "probe", &[])["alive"], true);
    }
    let more = call(&e, "more", &["2"]);
    assert_eq!(more["rowCount"], 2);
    call(&e, "disconnect", &[]);
}

#[test]
#[ignore = "要连真实数据库"]
fn 纯rust引擎全命令真库核对() {
    let e = RustEngine::new();

    // ── connect ────────────────────────────────────────────────
    let info = call(&e, "connect", &[&url(), &user(), &pass(), "false"]);
    println!("[connect] {info}");
    assert_eq!(info["product"], "Oracle");
    assert!(
        info["version"].as_str().unwrap_or("").starts_with("19"),
        "期望 19c，实际 {}",
        info["version"]
    );
    assert_eq!(info["autoCommit"], false);

    // ── exec：中文 / 精度 / 日期格式 ───────────────────────────
    let r = call(
        &e,
        "exec",
        &[
            "select '中文水印' as 名称, 12345678901234567890123 as 巨数, \
             date '2026-10-30' as 日期, 3.14 as 圆周率 from dual",
            "500",
            "30",
        ],
    );
    println!("[exec select] {r}");
    assert_eq!(r["kind"], "rows");
    assert_eq!(r["columns"].as_array().unwrap().len(), 4);
    let row = r["rows"][0].as_array().expect("rows[0] 应是数组");
    assert_eq!(row[0], "中文水印");
    // 超过 15 位的数字要留成字符串，否则 JSON 的 f64 会把末几位吃掉
    assert_eq!(row[1], "12345678901234567890123");
    assert_eq!(row[2], "2026-10-30 00:00:00", "日期格式要和 JVM 桥一致");
    assert_eq!(r["hasMore"], false);
    assert_eq!(r["rowCount"], 1);

    // ── 分页：多取几条，验证 hasMore + more ────────────────────
    let r = call(
        &e,
        "exec",
        &[
            "select rownum as rn from dual connect by level <= 5",
            "3",
            "30",
        ],
    );
    println!("[exec 分页] {r}");
    assert_eq!(r["rows"].as_array().unwrap().len(), 3);
    assert_eq!(r["hasMore"], true, "刚好取满应当认为可能还有");
    let more = call(&e, "more", &["3"]);
    println!("[more] {more}");
    assert_eq!(more["rows"].as_array().unwrap().len(), 2);
    assert_eq!(more["hasMore"], false);

    // ── DBMS_OUTPUT ───────────────────────────────────────────
    let r = call(
        &e,
        "exec",
        &["begin dbms_output.put_line('探针输出'); end;", "500", "30"],
    );
    println!("[exec plsql] {r}");
    assert_eq!(r["kind"], "update");
    let out = r["output"].as_array().expect("output 应是数组");
    assert!(
        out.iter().any(|v| v.as_str() == Some("探针输出")),
        "DBMS_OUTPUT 没抓到：{out:?}"
    );

    // ── 事务：建表/写入/回滚，不留痕 ──────────────────────────
    // 上一轮中途失败可能留下这张表，先清掉（没有就算了）
    let _ = e.call_blocking(
        "exec",
        &["drop table ncforge_probe_tmp purge", "500", "30"],
        Duration::from_secs(30),
    );
    // 生产账号常常没有 CREATE TABLE 权限，没权限就跳过这一段（下面的元数据改用现有表）
    let created = match e.call_blocking(
        "exec",
        &[
            "create table ncforge_probe_tmp (id number, name varchar2(20))",
            "500",
            "30",
        ],
        Duration::from_secs(60),
    ) {
        Ok(r) => {
            println!("[exec create] {r}");
            assert_eq!(r["kind"], "update");
            true
        }
        Err(err) => {
            println!(
                "[跳过建表] 账号没有建表权限：[{}] {}",
                err.code, err.message
            );
            false
        }
    };

    if created {
        let r = call(
            &e,
            "exec",
            &[
                "insert into ncforge_probe_tmp values (1, '甲')",
                "500",
                "30",
            ],
        );
        assert_eq!(r["updateCount"], 1);
        assert_eq!(r["tx"]["statements"], 1, "手动提交模式下应当记一次在途语句");

        let r = call(&e, "rollback", &[]);
        println!("[rollback] {r}");
        assert_eq!(r["tx"]["statements"], 0);

        // 自动提交：打开后 insert 直接落地，再删掉
        let r = call(&e, "autocommit", &["true"]);
        assert_eq!(r["tx"]["autoCommit"], true);
        let r = call(
            &e,
            "exec",
            &[
                "insert into ncforge_probe_tmp values (2, '乙')",
                "500",
                "30",
            ],
        );
        assert_eq!(r["updateCount"], 1);
        let r = call(
            &e,
            "exec",
            &["select count(*) from ncforge_probe_tmp", "500", "30"],
        );
        println!("[自动提交后 count] {r}");
        // NUMBER 一律给字符串（与 JVM 桥的 BigDecimal.toPlainString() 对齐）
        assert_eq!(
            r["rows"][0][0], "1",
            "回滚掉的那行不该在，自动提交的那行该在"
        );
        call(&e, "autocommit", &["false"]);
    }

    // ── 元数据：tables / ncNames / columns / indexes / ddl / schema ──
    let t = call(&e, "tables", &[]);
    let tables = t["tables"].as_array().expect("tables 应是数组");
    println!(
        "[tables] 共 {} 个，前 5 个: {:?}",
        tables.len(),
        &tables[..5.min(tables.len())]
    );
    assert!(tables.len() > 100, "NC 库表数不该只有 {}", tables.len());

    let names = call(&e, "ncNames", &[]);
    println!(
        "[ncNames] 共 {} 条",
        names["names"].as_object().map(|m| m.len()).unwrap_or(0)
    );

    // 元数据用「目标表」= 自己建的那张（建不了就用库里第一张真表）
    let target = if created {
        "ncforge_probe_tmp".to_string()
    } else {
        tables[0]["name"].as_str().unwrap_or("DUAL").to_string()
    };
    println!("[元数据目标表] {target}");

    let cols = call(&e, "columns", &[&target]);
    println!("[columns] {cols}");
    let col_list = cols["columns"].as_array().expect("columns 应是数组");
    assert!(!col_list.is_empty(), "{target} 没取到列");
    if created {
        assert_eq!(col_list.len(), 2);
        assert_eq!(col_list[0]["name"], "ID");
    }

    let idx = call(&e, "indexes", &[&target]);
    println!("[indexes] {idx}");

    let ddl = call(&e, "ddl", &[&target]);
    let ddl_text = ddl["ddl"].as_str().unwrap_or("");
    println!("[ddl] {}", &ddl_text[..200.min(ddl_text.len())]);
    assert!(
        ddl_text.contains(&target.to_uppercase()),
        "取到的 DDL 里没有表名"
    );

    let plan = call(&e, "explain", &[&format!("select * from {target}")]);
    println!("[explain] {plan}");
    assert!(
        plan["plan"]
            .as_array()
            .map(|a| !a.is_empty())
            .unwrap_or(false),
        "执行计划是空的：{plan}"
    );

    let sc = call(&e, "schema", &["0", "5"]);
    println!("[schema] {sc}");
    assert_eq!(sc["rows"].as_array().unwrap().len(), 5);
    assert_eq!(sc["nextOffset"], 5);

    // ── 收尾：删表 + 断开 ─────────────────────────────────────
    if created {
        let r = call(
            &e,
            "exec",
            &["drop table ncforge_probe_tmp purge", "500", "30"],
        );
        println!("[exec drop] {r}");
    }
    let r = call(&e, "ping", &[]);
    assert_eq!(r["alive"], true);
    call(&e, "disconnect", &[]);
    let r = call(&e, "ping", &[]);
    assert_eq!(r["alive"], false, "断开后不该还活着");

    // 断开后再执行要给出「还没连数据库」而不是崩
    let err = e
        .call_blocking(
            "exec",
            &["select 1 from dual", "10", "5"],
            Duration::from_secs(5),
        )
        .expect_err("断开后执行应当报错");
    assert_eq!(err.code, "sql");
    println!("[断开后执行] {} ", err.message);
}

/// 隐式结果集（`dbms_sql.return_result`）在**引擎层**的样子：每个结果集摊进 `sets`，
/// 顶层仍留第一个结果集给旧逻辑。
///
/// 这条是「块 c'」的门禁：驱动能取行（`db_refcursor_probe` 的 R8-R11）不等于界面上看得到，
/// 命令层到 JSON 这一段是另一个容易漏接的地方。
#[test]
#[ignore = "要连真实数据库"]
fn 纯rust引擎能取隐式结果集() {
    let e = RustEngine::new();
    call(&e, "connect", &[&url(), &user(), &pass(), "false"]);

    // 1 个结果集：sets[0] 与顶层 columns / rows 完全一致
    let r = call(
        &e,
        "exec",
        &[
            "declare rc sys_refcursor; \
             begin open rc for select 111 as a, 'abc' as b from dual; \
             dbms_sql.return_result(rc); end;",
            "500",
            "30",
        ],
    );
    println!("[隐式结果集 1 个] {r}");
    assert_eq!(r["kind"], "rows");
    let sets = r["sets"].as_array().expect("要有 sets 字段");
    assert_eq!(sets.len(), 1);
    assert_eq!(sets[0]["columns"].as_array().unwrap().len(), 2);
    assert_eq!(sets[0]["rows"][0][0], "111", "NUMBER 一律给字符串");
    assert_eq!(sets[0]["rows"][0][1], "abc");
    assert_eq!(sets[0]["rowCount"], 1);
    assert_eq!(r["rows"], sets[0]["rows"], "顶层 rows 要给第一个结果集");
    assert_eq!(r["columns"], sets[0]["columns"]);
    assert_eq!(r["hasMore"], false, "隐式结果集不留游标");

    // 2 个结果集：顺序与 return_result 调用顺序一致
    let r = call(
        &e,
        "exec",
        &[
            "declare rc1 sys_refcursor; rc2 sys_refcursor; \
             begin open rc1 for select 1 as n from dual; \
             open rc2 for select 'x' as s from dual; \
             dbms_sql.return_result(rc1); dbms_sql.return_result(rc2); end;",
            "500",
            "30",
        ],
    );
    println!("[隐式结果集 2 个] {r}");
    let sets = r["sets"].as_array().expect("要有 sets 字段");
    assert_eq!(sets.len(), 2);
    assert_eq!(sets[0]["columns"][0]["name"], "N");
    assert_eq!(sets[0]["rows"][0][0], "1");
    assert_eq!(sets[1]["columns"][0]["name"], "S");
    assert_eq!(sets[1]["rows"][0][0], "x");

    // 0 行结果集：列名仍在（客户端要靠它画表头）
    let r = call(
        &e,
        "exec",
        &[
            "declare rc sys_refcursor; \
             begin open rc for select dummy from dual where 1 = 0; \
             dbms_sql.return_result(rc); end;",
            "500",
            "30",
        ],
    );
    println!("[隐式结果集 0 行] {r}");
    let sets = r["sets"].as_array().expect("空结果集也要给 sets");
    assert_eq!(sets.len(), 1);
    assert_eq!(sets[0]["columns"].as_array().unwrap().len(), 1);
    assert_eq!(sets[0]["rows"].as_array().unwrap().len(), 0);

    // 普通 PL/SQL 块不该冒出 sets（否则前端会以为有结果集）
    let r = call(&e, "exec", &["begin null; end;", "500", "30"]);
    println!("[普通块] {r}");
    assert_eq!(r["kind"], "update");
    assert!(r.get("sets").is_none(), "没有 return_result 就不该有 sets");

    // 行数上限：每个结果集各取 max_rows 行，取满就标 hasMore
    let r = call(
        &e,
        "exec",
        &[
            "declare rc sys_refcursor; \
             begin open rc for select rownum as n from dual connect by level <= 5; \
             dbms_sql.return_result(rc); end;",
            "3",
            "30",
        ],
    );
    println!("[隐式结果集 截断] {r}");
    let sets = r["sets"].as_array().unwrap();
    assert_eq!(sets[0]["rows"].as_array().unwrap().len(), 3);
    assert_eq!(sets[0]["hasMore"], true, "取满要标 hasMore");

    // 连跑多次不留游标（引擎层也验一次：`call` 出错会直接 panic，
    // 撞上 open_cursors 上限时看到的就是 ORA-01000）
    for _ in 0..200 {
        call(
            &e,
            "exec",
            &[
                "declare rc sys_refcursor; \
                 begin open rc for select 1 from dual; \
                 dbms_sql.return_result(rc); end;",
                "500",
                "30",
            ],
        );
    }
    println!("[200 次隐式结果集] 没有 ORA-01000");

    call(&e, "disconnect", &[]);
}

///
/// 这条是 vendored 驱动补丁（`vendor/oracledb` 的 `BreakHandle`）的唯一端到端验证：
/// 单测只能证明「原子位被置了」，能不能真的把服务器那条语句打断只有真库能回答。
#[test]
#[ignore = "要连真实数据库"]
fn 纯rust引擎能在语句执行中途取消() {
    use std::sync::Arc;
    use std::time::Instant;

    let e = Arc::new(RustEngine::new());
    call(&e, "connect", &[&url(), &user(), &pass(), "false"]);

    let sql = "select count(*) from (select level from dual connect by level <= :1)";
    // Warm the same SQL's cache, then interrupt its slow execution.
    call(&e, "execBound", &[sql, "10", "10", "number", "2"]);
    let t0 = Instant::now();
    // 另起一个线程跑长语句：主线程要能在它阻塞期间调用 cancel
    let worker = {
        let e = e.clone();
        std::thread::spawn(move || {
            e.call_blocking(
                "execBound",
                &[sql, "10", "30", "number", "1000000000"],
                Duration::from_secs(60),
            )
        })
    };
    std::thread::sleep(Duration::from_secs(1));
    let sent = Instant::now();
    e.cancel().expect("cancel 应当接受请求");
    let out = worker.join().expect("执行线程不该崩");
    let elapsed = sent.elapsed();
    println!(
        "[cancel] 请求后 {:?} 返回；整条语句耗时 {:?}；结果 {:?}",
        elapsed,
        t0.elapsed(),
        out.as_ref().map(|_| "成功").map_err(|e| &e.message)
    );
    assert!(out.is_err(), "被取消的语句应当以错误返回，而不是正常跑完");
    assert!(
        elapsed < Duration::from_secs(10),
        "取消用了 {elapsed:?}，太慢（30 秒的语句没被打断？）"
    );

    // 取消之后连接必须还能用，否则这个能力等于「把连接弄死」
    let r = call(&e, "execBound", &[sql, "10", "10", "number", "2"]);
    assert_eq!(r["rows"][0][0], "2");
    println!("[cancel 后复用] ok");
    call(&e, "disconnect", &[]);
}

/// 回归：同一条 SQL 在上一页游标未取完时重执行，不许把 TTC 流弄脏。
///
/// 2026-11-08 的 `fe83580` 曾把 `prefetch_rows` / `fetch_array_size` 拉到 128。
/// vendor `oracledb 26.0.0-beta.5` 命中语句缓存的重执行
/// （`TTC_RPC_REEXECUTE_AND_FETCH`，num_iters 取 prefetch_rows）时，会把服务端
/// 预取的行包与新响应交错，第二次执行必报
/// `internal error: unknown TTC message type <随机值> at packet 1, offset …`，
/// 且连接从此永久错位。**换一条 SQL 反而正常**，很容易误判成偶发网络问题。
/// 小结果集不会触发（服务端一次就发完），所以这里必须用大表且留着分页游标。
#[test]
#[ignore = "要连真实数据库"]
fn same_sql_rerun_with_unfinished_cursor_keeps_stream_clean() {
    let e = RustEngine::new();
    call(&e, "connect", &[&url(), &user(), &pass(), "false"]);
    let sql = "select * from bd_material";
    for i in 0..3 {
        let r = call(&e, "exec", &[sql, "500", "30"]);
        assert_eq!(r["hasMore"], true, "第 {} 次应仍有下一页", i + 1);
    }
    // 换一条 SQL（不命中缓存重执行）也必须正常
    let r = call(
        &e,
        "exec",
        &["select count(*) from bd_material", "500", "30"],
    );
    assert_eq!(r["hasMore"], false);
    call(&e, "disconnect", &[]);
}

/// DDL 必须按 `all_objects` 的真实类型取，owner 写错时的报错得点名真实类型。
///
/// 2026-12-02 真库实测（`10.200.22.144/aier260824`，`HIS_INCOMEDATE` 在 `AIER633`
/// 下是 **TABLE**）：旧实现「TABLE 失败再试 VIEW」在 owner 传错时，最终抛的是 VIEW
/// 分支的错误——用户在界面上看到「对象 X 属于类型 VIEW」，而库里明明是张表，
/// 真因（owner 错）被完全盖住。
///
/// 顺便钉住另一件事：`get_ddl` 的绑定变量本身是好的。同一句 SQL 无论拼字面量还是
/// 走 `query_row` + bind，都能取到 DDL；`ORA-01008` 在这条链上复现不出来。
#[test]
#[ignore = "要连真实数据库"]
fn ddl_reports_real_object_type_when_owner_is_wrong() {
    let e = RustEngine::new();
    call(&e, "connect", &[&url(), &user(), &pass(), "false"]);
    let t = call(&e, "tables", &[]);
    let Some(name) = t["tables"][0]["name"].as_str() else {
        panic!("库里一张表都没有：{t}");
    };
    // all_tables 出来的对象，get_ddl 的类型就是 TABLE
    let ok = call(&e, "ddl", &[name]);
    assert!(
        ok["ddl"]
            .as_str()
            .unwrap_or("")
            .contains(name.to_uppercase().as_str()),
        "正常取 DDL 失败：{ok}"
    );

    // 对象名对、owner 错 —— 与前端 tab.schema 脏成 DEV 时的形态一致
    let bad = format!("NOSUCHSCHEMA.{name}");
    let err = e
        .call_blocking("ddl", &[bad.as_str()], Duration::from_secs(60))
        .expect_err("owner 不存在就该报错");
    assert!(
        err.message.contains("属于类型 TABLE"),
        "报错必须点名真实类型 TABLE，不能是 VIEW：{}",
        err.message
    );
    assert!(
        !err.message.contains("属于类型 VIEW"),
        "TABLE 被说成 VIEW 会把 owner 传错这个真因盖掉：{}",
        err.message
    );
    call(&e, "disconnect", &[]);
}

/// 分组执行（`execScript`）：一批语句一次往返，出错即停 / 跳过继续两套语义，
/// 以及 `dbms_output` 攒到批次边界再取的分组回填。
///
/// 为什么必须真库：Rust 引擎里这条命令是「循环 + 延迟取输出」的**状态机**，
/// 单元测试造不出 `get_line` 的真实缓冲语义（攒着取不会丢行、归属挪到下一条）。
#[test]
#[ignore = "要连真实数据库"]
fn 分组执行按批返回且出错即停可切换继续() {
    let e = RustEngine::new();
    call(&e, "connect", &[&url(), &user(), &pass(), "false"]);

    let ok_sql = "insert into plan_table(statement_id) values ('g')";
    let bad_sql = "insert into no_such_table_g values (1)";

    // ① 出错即停：只回两条，第二条是错误
    let stopped = call(
        &e,
        "execScript",
        &[
            "10", "30", "false", "stop", ok_sql, "g1", bad_sql, "g2", ok_sql, "g3",
        ],
    );
    let rs = stopped["results"].as_array().expect("要有 results");
    assert_eq!(rs.len(), 2, "出错即停就该只回两条：{stopped}");
    assert_eq!(rs[1]["kind"], "error");
    assert!(rs[1]["error"].as_str().unwrap_or("").contains("ORA-00942"));

    // ② 跳过继续：三条都跑，中间那条带错
    let cont = call(
        &e,
        "execScript",
        &[
            "10", "30", "false", "continue", ok_sql, "h1", bad_sql, "h2", ok_sql, "h3",
        ],
    );
    let rs = cont["results"].as_array().expect("要有 results");
    assert_eq!(rs.len(), 3, "跳过继续就该三条都回：{cont}");
    assert_eq!(rs[1]["kind"], "error");
    assert_eq!(rs[2]["kind"], "update");

    // ③ 输出攒到批次边界：PL/SQL 块打印的行挂在它自己那一条上
    let out = call(
        &e,
        "execScript",
        &[
            "10",
            "30",
            "false",
            "stop",
            ok_sql,
            "o1",
            "begin dbms_output.put_line('group-line'); end;",
            "o2",
        ],
    );
    let groups = out["outputs"].as_array().expect("要有 outputs");
    assert_eq!(groups[0][0], 2, "输出应挂在第 2 条之后：{out}");
    assert!(groups[0][1]
        .as_array()
        .unwrap()
        .iter()
        .any(|v| v.as_str().unwrap_or("").contains("group-line")));

    // ④ 批次结束后普通 exec 还得能取到输出（延迟标志必须复位）
    let after = call(
        &e,
        "exec",
        &[
            "begin dbms_output.put_line('after-batch'); end;",
            "10",
            "30",
            "false",
        ],
    );
    assert!(
        after["output"]
            .as_array()
            .is_some_and(|a| a.iter().any(|v| v.as_str() == Some("after-batch"))),
        "批次结束后输出没复位：{after}"
    );

    call(&e, "rollback", &[]);
    call(&e, "disconnect", &[]);
}
