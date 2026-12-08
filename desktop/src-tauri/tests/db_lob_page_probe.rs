//! LOB 详情取数真库探针（默认忽略）。
//!
//! 仅限专用测试库：显式提供 NC_RUST_URL / NC_RUST_USER / NC_RUST_PASS，
//! 并设置 NC_DB_PROBE_ALLOW_DDL=true 才允许执行。没有默认凭据，不读取用户业务表。
//! 每个测试只创建独立名称的临时表，Drop 仅清理由本次成功创建的对象。
//! 通过 scripts/rust-gate.mjs test --test db_lob_page_probe -- --ignored --test-threads=1 运行。

use nc_forge::db_rust::RustEngine;
use serde_json::Value;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

static NEXT: AtomicUsize = AtomicUsize::new(0);

struct Probe {
    engine: RustEngine,
    table: String,
    created: bool,
}

impl Probe {
    fn new(columns: &str) -> Self {
        assert_eq!(
            std::env::var("NC_DB_PROBE_ALLOW_DDL").as_deref(),
            Ok("true"),
            "仅限测试库，须明确授权 NC_DB_PROBE_ALLOW_DDL=true"
        );
        let required = |key| std::env::var(key).expect("必须显式提供测试库 URL / 账号 / 密码");
        let url = required("NC_RUST_URL");
        let user = required("NC_RUST_USER");
        let pass = required("NC_RUST_PASS");
        let mut probe = Self {
            engine: RustEngine::new(),
            table: format!(
                "ncf_lob_{}_{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::SeqCst)
            ),
            created: false,
        };
        probe.call("connect", &[&url, &user, &pass, "false"]);
        // 若名字碰撞，CREATE 失败即停止；绝不预先 DROP 一个非本次创建的对象。
        probe.exec(&format!(
            "create global temporary table {} ({columns}) on commit preserve rows",
            probe.table
        ));
        probe.created = true;
        probe
    }

    fn call(&self, command: &str, args: &[&str]) -> Value {
        self.engine
            .call_blocking(command, args, Duration::from_secs(120))
            .unwrap_or_else(|err| panic!("命令 {command} 失败：[{}] {}", err.code, err.message))
    }

    fn exec(&self, sql: &str) -> Value {
        self.call("exec", &[sql])
    }

    fn lob(&self, budget: &str) -> Value {
        self.call(
            "lobValue",
            &[
                &format!("select c from {}", self.table),
                "0",
                "C",
                budget,
                "true",
            ],
        )
    }
}

impl Drop for Probe {
    fn drop(&mut self) {
        if self.created {
            let _ = self.engine.call_blocking(
                "exec",
                &[&format!("drop table {} purge", self.table)],
                Duration::from_secs(60),
            );
        }
    }
}

#[test]
#[ignore = "需专用测试库及显式 DDL 授权"]
fn long_raw_has_no_offset_paging() {
    let probe = Probe::new("c long raw");
    probe.exec(&format!(
        "insert into {} (c) values (utl_raw.cast_to_raw(rpad('A', 2000, 'A')))",
        probe.table
    ));
    for sql in [
        format!("select substr(c, 1, 500) from {}", probe.table),
        format!(
            "update {} set c = c || utl_raw.cast_to_raw(rpad('B', 2000, 'B'))",
            probe.table
        ),
    ] {
        let error = probe
            .engine
            .call_blocking("exec", &[&sql], Duration::from_secs(60))
            .expect_err("LONG RAW 不应支持 SQL 分段或拼接");
        assert!(error.message.contains("ORA-00932"));
    }
}

#[test]
#[ignore = "需专用测试库及显式 DDL 授权"]
fn lob_value_budget_is_bytes_for_long_raw() {
    let probe = Probe::new("c long raw");
    probe.exec(&format!(
        "insert into {} (c) values (utl_raw.cast_to_raw(rpad('A', 2000, 'A')))",
        probe.table
    ));
    let full = probe.lob("4194304");
    assert_eq!(full["size"], 2000);
    assert_eq!(full["chars"], 4000);
    assert_eq!(full["truncated"], false);
    let cut = probe.lob("1500");
    assert_eq!(cut["chars"], 3000);
    assert_eq!(cut["size"], 1500);
    assert_eq!(cut["value"].as_str().unwrap().len(), 3000);
    assert_eq!(cut["truncated"], true);
}

#[test]
#[ignore = "需专用测试库及显式 DDL 授权"]
fn lob_value_reads_to_budget_and_cuts_exactly() {
    let probe = Probe::new("c clob");
    probe.exec(&format!(
        "declare c clob; begin dbms_lob.createtemporary(c, false); \
         for i in 1..1000 loop dbms_lob.append(c, rpad('x', 1000, 'x')); end loop; \
         insert into {} (c) values (c); dbms_lob.freetemporary(c); end;",
        probe.table
    ));
    for budget in ["4194304", "1000000"] {
        let full = probe.lob(budget);
        assert_eq!(full["chars"], 1_000_000);
        assert_eq!(full["size"], 1_000_000);
        assert_eq!(full["truncated"], false);
        assert_eq!(full["value"].as_str().unwrap().chars().count(), 1_000_000);
    }
    let cut = probe.lob("1000");
    assert_eq!(cut["chars"], 1000);
    assert_eq!(cut["truncated"], true);
    assert_eq!(cut["value"].as_str().unwrap().chars().count(), 1000);
}
