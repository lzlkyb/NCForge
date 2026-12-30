//! 壳子 crate 根。业务模块在此声明（与 commands/ 的子模块一一对应）。
//!
//! 现有模块即壳子全部家当：
//! - `branding`：显示名单一来源
//! - `commands`：IPC 命令层（聚合，实现在 commands/ 子模块）
//! - `config` / `state`：配置与托管状态
//! - `security`：安全原语（路径白名单）
//!
//! 加业务模块时在此 `pub mod xxx;`，实现放 `src/xxx.rs`（关注点够大就开目录），
//! 命令层在 `src/commands/xxx_cmds.rs`，在 `commands/mod.rs` 声明 + `pub use`，
//! 最后在 `main.rs` 的 `invoke_handler!` 注册。四处，缺一不可。

pub mod app_error;
pub mod app_lifecycle;
pub mod atomic_file;
pub mod bind_resolver;
pub mod bmf_excel;
pub mod bmf_export;
pub mod bmf_gen;
pub mod bmf_gen_java;
pub mod bmf_gen_manifest;
pub mod bmf_gen_plan;
pub mod bmf_gen_snapshot;
pub mod bmf_gen_sql;
pub mod bmf_gen_types;
pub mod bmf_gen_write;
pub mod bmf_index;
pub mod bmf_model;
pub mod bmf_nchome;
pub mod bmf_publish;
pub mod bmf_refs;
pub mod bmf_resolve;
pub mod bmf_rules;
pub mod bmf_scaffold;
pub mod bmf_semantics;
pub mod bmf_transaction;
pub mod bmf_types;
pub mod bmf_write;
pub mod boot_timing;
pub mod branding;
pub mod build_layout;
pub mod build_state;
/// 读 cc-bridge 变更日志（按需求审查）。
pub mod cc_journal;
pub mod change_shelf;
pub mod class_fp;
pub mod class_pool;
pub mod commands;
pub mod compile;
pub mod compile_diag;
pub mod compile_dirty;
pub mod config;
pub mod config_io;
// 搜索内容包：工作区文本的压缩快照（`search.rs` 的首选数据源）
pub mod content_pack;
/// Rust 侧崩溃现场：panic 落盘 + 异常退出标记（前端有 ErrorBoundary，后端此前什么都没有）。
pub mod crash;
pub mod db_bridge;
pub mod db_conns;
pub mod db_engine;
pub mod db_file_export;
/// 危险语句守卫（无 WHERE 的 UPDATE/DELETE）。口径与 `src/lib/sqlDanger.ts` 一致，
/// 前端负责弹框、这里负责不可绕过。
pub mod db_guard;
pub mod db_import;
pub mod db_rust;
pub mod db_schema;
pub mod db_struct;
pub mod db_transfer;
pub mod db_transfer_destination;
pub mod db_transfer_job;
pub mod db_transfer_xlsx;
pub mod db_value_search;
pub mod db_zh;
pub mod debug;
/// Phase 1 声明索引（`types.idx`）的读取器；写出端在 `ecj-bridge/NcIndexer.java`。
pub mod decl_drift;
pub mod decl_index;
pub mod decompile;
/// 一键诊断包：白名单收集 + 脱敏 + 打 zip（打包前必须由界面逐项确认）。
pub mod diagnostics;
pub mod ecj_worker;
pub mod eclipse_cp;
pub mod encoding_reg;
/// Phase 1 声明索引的持有、懒构建与跳转查询（与 jdt.ls 无生命周期关系）。
pub mod fast_decl;
/// Phase 1 快速跳转：不启 jdt.ls，用声明索引回答「这个标识符定义在哪」。
pub mod fast_definition;
/// 成员级跳转：`vo.getCode()` / `this.x` / 局部变量 → 声明行（类型级之上的一层）。
pub mod fast_member;
pub mod file_template;
/// 前端错误落盘（UTF-8，独立于 GBK 的 NC 日志通道）。
pub mod frontend_log;
pub mod ftp;
pub mod hotswap;
pub mod jar_symbols;
pub mod java_bridge;
pub mod java_comments;
mod java_members;
mod java_tree;
pub mod java_type_cache;
pub mod java_type_completion;
pub mod java_types;
pub mod jvm_runtime;
pub mod lang;
pub mod lang_pathmap;
pub mod launch;
pub mod launch_args;
pub mod launch_config;
pub mod launch_migrate;
pub mod library_index;
pub mod library_search;
pub mod library_source;
pub mod local_history;
pub mod lsp;
mod maintenance_memory;
mod maintenance_storage;
pub mod md_dict;
pub mod md_dict_sql;
pub mod module_graph;
/// 跳转结果的「工作区源码优先」改写（跨模块 jdt:// → 真实 .java）。
pub mod nav_source;
pub mod nc_home;
pub mod nc_home_scan;
pub mod nc_index;
pub mod nc_log;
pub mod nc_log_follow;
pub mod nc_log_rules;
pub mod nc_log_search;
pub mod nc_manifest;
pub mod nc_password;
pub mod nc_port;
pub mod nc_upm;
pub mod nchome_browse;
pub mod nchome_deploy;
pub mod patch_build;
pub mod patch_view;
pub mod release_client;
pub mod release_wait;
/// 需求表：需求、文件归属、当前需求（按需求审查）。
pub mod req_store;
pub mod req_versions;
pub mod resource_pack;
pub mod retry;
/// 按改动块的「已审」落盘。
pub mod review_blocks;
pub mod search;
pub mod security;
pub mod server;
pub mod service_log;
pub mod shadow;
pub mod sql_export;
pub mod sql_refs;
pub mod src_notes;
pub mod state;
pub mod status_probe;
pub mod svn_backup;
pub mod svn_bridge;
pub mod svn_cred;
pub mod svn_history;
pub mod svn_review;
pub mod svn_status_cache;
pub mod svn_view;
pub mod watcher;
mod watcher_rules;
pub mod workspace;
pub mod workspace_projects;
pub mod workspace_types;
pub mod xlsx_date;
pub mod xlsx_read;

/// 测试专用工具（临时目录等）。只在 `cfg(test)` 下编译：unit test 用
/// `crate::test_support::tmp("tag")`，它就藏在这里。
#[cfg(test)]
pub mod test_support;

// main.rs 用 `use nc_forge::*;` 一把引入；AppState 是最常被引用的托管状态，
// 在根上再导出，避免 main.rs 里写 `use nc_forge::state::AppState` 的长路径。
pub use state::AppState;

/// 统一桌面通知入口：`notifications` feature 关闭时是 no-op。
///
/// **放在 lib 而不是 main**：业务侧（服务、下载、更新）都要能调它，而 `main.rs` 是
/// 二进制 crate，那里的函数对外不可见、也没有调用方——以前它挂在 `main.rs` 上，
/// 只能靠 `#[allow(dead_code)]` 压住 warning（审查报告 P2-10）。作为 lib 的公开
/// API 之后，它既是真的接入点，也不再是「需要读者相信只是暂时没用」的死代码。
///
/// 调用方只需要「发一句话」，不必重复 `#[cfg(feature = ...)]`。
#[cfg(feature = "notifications")]
pub fn notify_toast(handle: &tauri::AppHandle, body: &str) {
    use tauri_plugin_notification::NotificationExt;
    // 失败必须留痕：插件 desktop 侧 permission_state() 硬编码返回 Granted，
    // 查不出真实授权状态——show() 的 Err 是唯一信号，`let _ =` 吞掉会静默。
    if let Err(e) = handle
        .notification()
        .builder()
        .title(branding::APP_DISPLAY_NAME)
        .body(body)
        .show()
    {
        log::warn!("桌面通知发送失败：{e}");
    }
}

#[cfg(not(feature = "notifications"))]
pub fn notify_toast(_handle: &tauri::AppHandle, _body: &str) {}

pub mod prewarm_budget;

pub mod classpath_sources;
pub mod java_run;
pub mod process_budget;
pub mod workspace_edit;
