//! 真库冒烟：验证 Rust 侧发的四段协议被 Java 桥正确接受，且多条会话真的共用一个进程。
//!
//! **默认不跑**（`#[ignore]`）：要一台能连到 NC 数据库的机器，CI 上没有。
//! 本地手动跑：
//!
//! ```bash
//! NC_HOME=D:/ncc/1909home \
//! NC_DB_DS=design \
//!   cargo test --test db_bridge_live -- --ignored --nocapture
//! ```
//!
//! 为什么要这个测试而不是只靠单测：协议是**跨语言**的（Rust 拼行、Java 解行），
//! 两边各自「自测通过」并不能保证对得上。这里用真实的 `ncdb.jar` 走一遍
//! `EngineHandle → Bridge → Java` 全链路，是唯一能发现「字段错位」的地方。

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use nc_forge::db_bridge;
use nc_forge::db_engine::EngineHandle;

fn home() -> Option<PathBuf> {
    std::env::var("NC_HOME")
        .ok()
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
}

fn jar() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/ncdb/ncdb.jar")
}

fn env_for(nc_home: &Path) -> db_bridge::BridgeEnv {
    let driver = db_bridge::find_driver(nc_home)
        .unwrap_or_else(|| panic!("{} 下没有 Oracle 驱动", nc_home.display()));
    db_bridge::env(
        nc_home.join("ufjdk/bin/java.exe"),
        jar(),
        driver,
        db_bridge::nc_decrypt_jars(nc_home),
        std::env::temp_dir().join("ncforge-db-live"),
    )
}

#[test]
#[ignore = "要连真实数据库"]
fn 两条会话共用一个桥进程并且各自可用() {
    let Some(nc_home) = home() else {
        println!("没有设 NC_HOME，跳过");
        return;
    };
    let ds = std::env::var("NC_DB_DS").unwrap_or_else(|_| "design".into());
    let bridge = Arc::new(db_bridge::Bridge::new(env_for(&nc_home)));
    let home_s = nc_home.display().to_string();

    let a = EngineHandle::java(bridge.clone(), "live-a");
    let b = EngineHandle::java(bridge.clone(), "live-b");

    let out = a
        .call_blocking(
            "connectProp",
            &[&home_s, &ds, "false"],
            Duration::from_secs(60),
        )
        .expect("会话 A 应该连得上（先确认 VPN 与 prop.xml）");
    println!(
        "A 连上：{}",
        out.get("version").and_then(|v| v.as_str()).unwrap_or("?")
    );

    b.call_blocking(
        "connectProp",
        &[&home_s, &ds, "false"],
        Duration::from_secs(60),
    )
    .expect("会话 B 应该连得上");

    // 两条会话各查一次：结果里的别名不同，能确认响应没有串台
    let ra = a
        .call_blocking(
            "exec",
            &["select 11 as a from dual", "5", "30"],
            Duration::from_secs(60),
        )
        .expect("A 查询");
    let rb = b
        .call_blocking(
            "exec",
            &["select 22 as b from dual", "5", "30"],
            Duration::from_secs(60),
        )
        .expect("B 查询");
    assert_eq!(ra["rows"][0][0], "11", "A 拿到了别人的结果：{ra}");
    assert_eq!(rb["rows"][0][0], "22", "B 拿到了别人的结果：{rb}");

    // 整个 bridge 只有一个进程：hello 回的 sessions 计数能佐证（顺带验证无会话命令）
    let hello = a.call_blocking("hello", &[], Duration::from_secs(10));
    match hello {
        Ok(v) => println!("hello: {v}"),
        Err(e) => panic!("hello 失败：{e}"),
    }

    a.shutdown();
    b.shutdown();
}

/// 列中文名（`db_meta kind=columnsZh`）走 JVM 桥能不能真的取到。
///
/// 生产默认走 JVM 桥，这条盯三件事：
/// ① 取得到（Java 侧 `query` 命令 + Rust 侧 `db_zh` 组装）；
/// ② 键是「表名|列名」且**小写** —— 前端按 lower 拼键，大小写不对永远命中不了；
/// ③ **不抢 `exec` 的游标**：查中文名之后，上一次结果集的「加载更多」还得能用。
///    这条最容易漏：`exec` 开头就 `closeCursor()`，图省事借它查元数据会把用户
///    正在看的结果顶掉，症状是「加载更多忽然没了」。
#[test]
#[ignore = "要连真实数据库"]
fn 列中文名走jvm桥能取到且不抢游标() {
    let Some(nc_home) = home() else {
        println!("没有设 NC_HOME，跳过");
        return;
    };
    let ds = std::env::var("NC_DB_DS").unwrap_or_else(|_| "design".into());
    let bridge = Arc::new(db_bridge::Bridge::new(env_for(&nc_home)));
    let home_s = nc_home.display().to_string();
    let h = EngineHandle::java(bridge.clone(), "live-zh");
    h.call_blocking(
        "connectProp",
        &[&home_s, &ds, "false"],
        Duration::from_secs(60),
    )
    .expect("应该连得上（先确认 VPN 与 prop.xml）");

    let out = h
        .columns_zh("bd_material", Duration::from_secs(60))
        .expect("columnsZh 不应报错");
    let names = out
        .get("names")
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default();
    println!("count={:?}", out.get("count"));
    let sample: Vec<String> = names
        .iter()
        .take(6)
        .map(|(k, v)| format!("{k}={}", v.as_str().unwrap_or("?")))
        .collect();
    println!("样本：{}", sample.join(" / "));

    assert!(!names.is_empty(), "JVM 桥没取到任何列中文名：{out}");
    let code = names
        .get("bd_material|code")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    assert!(!code.is_empty(), "bd_material|code 应该有中文名：{out}");
    println!("bd_material.code = {code}");

    // 游标不能被顶掉：先开一条留下游标的查询，再取中文名，然后还能接着取行
    let first = h
        .call_blocking(
            "exec",
            &["select code from bd_material", "5", "30"],
            Duration::from_secs(60),
        )
        .expect("先跑一条会被截断的查询");
    assert_eq!(first["hasMore"], true, "这条查询应该留下游标：{first}");
    h.columns_zh("bd_material", Duration::from_secs(60))
        .expect("取中文名");
    let more = h
        .call_blocking("more", &["5"], Duration::from_secs(60))
        .expect("取完中文名之后「加载更多」还得能用（游标被顶掉了）");
    assert_eq!(more["rowCount"], 5, "续取应该拿到 5 行：{more}");
    println!("续取 {} 行，游标没被抢", more["rowCount"]);
    h.shutdown();
}

#[test]
#[ignore = "要连真实数据库"]
fn 取消能中断正在执行的语句() {
    let Some(nc_home) = home() else {
        println!("没有设 NC_HOME，跳过");
        return;
    };
    let ds = std::env::var("NC_DB_DS").unwrap_or_else(|_| "design".into());
    let bridge = Arc::new(db_bridge::Bridge::new(env_for(&nc_home)));
    let home_s = nc_home.display().to_string();
    let h = EngineHandle::java(bridge.clone(), "live-c");
    h.call_blocking(
        "connectProp",
        &[&home_s, &ds, "false"],
        Duration::from_secs(60),
    )
    .expect("应该连得上");

    // 20 秒的语句：不取消的话这个测试要跑 20 秒；取消成功它会在几秒内以 ORA-01013 结束
    let t0 = std::time::Instant::now();
    let canceller = {
        let h = EngineHandle::java(bridge.clone(), "live-c");
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(2));
            h.cancel()
        })
    };
    let r = h.call_blocking(
        "exec",
        &["begin dbms_lock.sleep(20); end;", "0", "60"],
        Duration::from_secs(60),
    );
    let took = t0.elapsed();
    let cancel_ok = canceller.join().expect("取消线程不应 panic");

    println!("耗时 {took:?}，取消结果 {cancel_ok:?}，执行结果 {r:?}");
    let err = r.expect_err("被取消的语句应该返回错误");
    assert!(
        err.message.contains("1013"),
        "应该报 ORA-01013，实际：{}",
        err.message
    );
    assert!(took < Duration::from_secs(15), "取消没生效：等了 {took:?}");
}

/// 分组执行（`execScript`）在 JVM 桥上同样成立：出错即停 / 跳过继续 / 输出分组 / 复位。
///
/// 为什么必须真桥：这条路径跨语言——Rust 拼 `\t` 分隔的行、Java 拆行并按对取参数。
/// 两边各自「单测通过」并不能保证对得上；而且 `dbms_output` 的延迟取法只有真的
/// 打印过才知道有没有被吞掉。
#[test]
#[ignore = "要连真实数据库"]
fn 分组执行在jvm桥上出错即停并可切换继续() {
    let Some(nc_home) = home() else {
        println!("没有设 NC_HOME，跳过");
        return;
    };
    let ds = std::env::var("NC_DB_DS").unwrap_or_else(|_| "design".into());
    let home_s = nc_home.display().to_string();
    let bridge = Arc::new(db_bridge::Bridge::new(env_for(&nc_home)));
    let e = EngineHandle::java(bridge.clone(), "grp-a");
    e.call_blocking(
        "connectProp",
        &[&home_s, &ds, "false"],
        Duration::from_secs(60),
    )
    .expect("应该连得上（先确认 VPN 与 prop.xml）");

    let ok_sql = "insert into plan_table(statement_id) values ('g')";
    let bad_sql = "insert into no_such_table_g values (1)";

    let stopped = e
        .call_blocking(
            "execScript",
            &[
                "10", "30", "false", "stop", ok_sql, "g1", bad_sql, "g2", ok_sql, "g3",
            ],
            Duration::from_secs(120),
        )
        .expect("SQL 错不该让整批失败");
    let rs = stopped["results"].as_array().expect("要有 results");
    assert_eq!(rs.len(), 2, "出错即停就该只回两条：{stopped}");
    assert_eq!(rs[1]["kind"], "error");
    assert!(rs[1]["error"].as_str().unwrap_or("").contains("ORA-00942"));

    let cont = e
        .call_blocking(
            "execScript",
            &[
                "10", "30", "false", "continue", ok_sql, "h1", bad_sql, "h2", ok_sql, "h3",
            ],
            Duration::from_secs(120),
        )
        .expect("SQL 错不该让整批失败");
    let rs = cont["results"].as_array().expect("要有 results");
    assert_eq!(rs.len(), 3, "跳过继续就该三条都回：{cont}");
    assert_eq!(rs[1]["kind"], "error");
    assert_eq!(rs[2]["kind"], "update");

    let out = e
        .call_blocking(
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
            Duration::from_secs(120),
        )
        .expect("PL/SQL 块应成功");
    let groups = out["outputs"].as_array().expect("要有 outputs");
    assert_eq!(groups[0][0], 2, "输出应挂在第 2 条之后：{out}");
    assert!(groups[0][1]
        .as_array()
        .unwrap()
        .iter()
        .any(|v| v.as_str().unwrap_or("").contains("group-line")));

    // 批次结束后普通 exec 还得能取到输出（deferOutput 必须复位）
    let after = e
        .call_blocking(
            "exec",
            &[
                "begin dbms_output.put_line('after-batch'); end;",
                "10",
                "30",
                "false",
            ],
            Duration::from_secs(60),
        )
        .expect("单条 exec 应成功");
    assert!(
        after["output"]
            .as_array()
            .is_some_and(|a| a.iter().any(|v| v.as_str() == Some("after-batch"))),
        "批次结束后输出没复位：{after}"
    );

    let _ = e.call_blocking("rollback", &[], Duration::from_secs(60));
    e.shutdown();
    bridge.shutdown();
}

/// 详情页「加载完整值」走 JVM 桥能不能读到 4 MiB 预算、并按预算裁。
///
/// 生产默认就是这条桥（`EngineHandle::java`），Rust 引擎那边的 `lobValue` 真库测试绿了
/// 不代表这里也绿：两端各自算 `max`、各自判 `truncated`，字段错位只有真库能发现。
/// 重点看三件事：
/// ① 4 MiB 预算能读全 100 万字符 CLOB；
/// ② **正好等于预算**时 `truncated=false`（旧写法 `chars >= max` 会误报）；
/// ③ 预算紧时正文里**不带**中文尾注——尾注会混进十六进制解码与 JSON 解析。
#[test]
#[ignore = "要连真实数据库"]
fn 详情页取全值走jvm桥按预算裁() {
    assert_eq!(
        std::env::var("NC_DB_PROBE_ALLOW_DDL").as_deref(),
        Ok("true"),
        "仅限专用测试库，须显式授权 DDL"
    );
    let table = format!("ncf_jlob_{}", std::process::id());
    let Some(nc_home) = home() else {
        println!("没有设 NC_HOME，跳过");
        return;
    };
    let ds = std::env::var("NC_DB_DS").unwrap_or_else(|_| "design".into());
    let bridge = Arc::new(db_bridge::Bridge::new(env_for(&nc_home)));
    let home_s = nc_home.display().to_string();
    let h = EngineHandle::java(bridge.clone(), "live-lob");
    h.call_blocking(
        "connectProp",
        &[&home_s, &ds, "false"],
        Duration::from_secs(60),
    )
    .expect("应该连得上（先确认 VPN 与 prop.xml）");

    // 不预先删除固定表名：名字冲突应停止，绝不删除非本次创建的对象。
    h.call_blocking(
        "exec",
        &[
            &format!(
                "create global temporary table {table} (id number, c clob) on commit preserve rows"
            ),
            "1",
            "30",
        ],
        Duration::from_secs(60),
    )
    .expect("建临时表失败");
    h.call_blocking(
        "exec",
        &[
            &format!(
                "declare c clob; begin \
             dbms_lob.createtemporary(c, false); \
             for i in 1..1000 loop dbms_lob.append(c, rpad('x', 1000, 'x')); end loop; \
             insert into {table} (id, c) values (1, c); dbms_lob.freetemporary(c); end;"
            ),
            "1",
            "30",
        ],
        Duration::from_secs(120),
    )
    .expect("造 100 万字符 CLOB 失败");

    let sql = format!("select c from {table} where id = 1");
    let budget = |max: &str| {
        h.call_blocking(
            "lobValue",
            &[&sql, "0", "C", max, "true"],
            Duration::from_secs(120),
        )
        .expect("lobValue 失败")
    };

    let full = budget("4194304");
    println!(
        "① 4 MiB：chars={} size={} truncated={}",
        full["chars"], full["size"], full["truncated"]
    );
    assert_eq!(full["chars"], 1_000_000);
    assert_eq!(full["truncated"], false);
    assert_eq!(
        full["value"].as_str().unwrap().chars().count(),
        1_000_000,
        "正文必须正好是原值，不能带尾注"
    );

    let cut = budget("1000");
    println!(
        "② 1000：chars={} truncated={}",
        cut["chars"], cut["truncated"]
    );
    assert_eq!(cut["chars"], 1000);
    assert_eq!(cut["truncated"], true);
    assert!(
        !cut["value"].as_str().unwrap().contains("个字符，只显示前"),
        "详情页正文不能混进预览尾注：{}",
        cut["value"]
    );

    let exact = budget("1000000");
    println!("③ 正好 100 万：truncated={}", exact["truncated"]);
    assert_eq!(exact["truncated"], false, "正好等于上限的完整值不能报截断");

    let _ = h.call_blocking(
        "exec",
        &[&format!("drop table {table} purge"), "1", "30"],
        Duration::from_secs(60),
    );
    h.shutdown();
    bridge.shutdown();
}
