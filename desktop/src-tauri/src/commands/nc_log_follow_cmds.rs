use std::path::Path;
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use super::nc_log_cmds::{
    attach, home_root, in_window, pick_files, Entry, QueryArgs, DEFAULT_LIMIT, DEFAULT_SLOW_MS,
    MAX_FILES_AUTO, MAX_FILES_TOTAL,
};
use crate::app_error::AppError;
use crate::nc_log::{self, LogRecord};
use crate::nc_log_follow;
use crate::state::AppState;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowArgs {
    pub query: QueryArgs,
    pub cursor: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowResult {
    pub cursor: String,
    pub entries: Vec<Entry>,
    pub rotated: bool,
    pub changed_home: bool,
    pub watched_files: usize,
    pub read_failures: usize,
    pub clipped: bool,
}

#[tauri::command]
pub async fn nc_log_follow(
    state: tauri::State<'_, Arc<AppState>>,
    args: FollowArgs,
) -> Result<FollowResult, AppError> {
    let home = state.config.read().await.nc_home.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (root, server) = home_root(home.as_deref())
            .map_err(|e| AppError::env("log.followHomeUnavailable", e))?;
        let all = nc_log::resolve_current_loggers(Path::new(&root), server.as_deref());
        let files = pick_files(&all, args.query.loggers.as_deref(), MAX_FILES_AUTO);
        let batch = nc_log_follow::read(&root, &files, args.cursor.as_deref(), MAX_FILES_TOTAL)
            .map_err(|e| {
                AppError::internal(
                    "log.followCursorFailed",
                    format!("保存日志跟随游标失败：{e}"),
                )
            })?;
        Ok(FollowResult {
            cursor: batch.cursor,
            entries: filter_entries(batch.records, &args.query),
            rotated: batch.rotated,
            changed_home: batch.changed_home,
            watched_files: files.len(),
            read_failures: batch.read_failures,
            clipped: batch.clipped,
        })
    })
    .await
    .map_err(|e| AppError::internal("log.followTaskFailed", format!("跟随日志读取失败：{e}")))?
}

fn filter_entries(records: Vec<LogRecord>, query: &QueryArgs) -> Vec<Entry> {
    let slow_ms = query.min_cost_ms.unwrap_or(DEFAULT_SLOW_MS);
    let only_problems = query.only_problems.unwrap_or(true);
    let limit = query.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, DEFAULT_LIMIT) as usize;
    let mut entries: Vec<_> = records
        .into_iter()
        .filter(|record| in_window(record, query.since_ts.as_deref(), query.until_ts.as_deref()))
        .map(|record| attach(record, slow_ms))
        .filter(|entry| !only_problems || entry.verdict.is_some())
        .collect();
    // A single poll can advance several loggers and both generations of a rotated file.
    entries.reverse();
    entries.sort_by(|a, b| b.record.ts.cmp(&a.record.ts));
    entries.truncate(limit);
    entries
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follows_the_same_time_and_slow_sql_filters_as_query() {
        let records = nc_log::parse_text(
            "warningsql",
            "warningsql.log",
            concat!(
                "$$ts=2026-12-10 09:00:00$$msg=select 1|costtime=2000|\n",
                "$$ts=2026-12-10 10:00:00$$msg=select 2|costtime=999|\n",
                "$$ts=2026-12-10 10:00:01$$msg=select 3|costtime=1000|\n",
            ),
            1,
        );
        let mut args = QueryArgs {
            since_ts: Some("2026-12-10 10:00:00".into()),
            ..QueryArgs::default()
        };
        let hits = filter_entries(records.clone(), &args);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].verdict.as_ref().unwrap().rule, "slow-sql");
        assert_eq!(hits[0].record.line_no, 3);
        args.only_problems = Some(false);
        let hits = filter_entries(records, &args);
        assert_eq!(
            hits.iter().map(|e| e.record.line_no).collect::<Vec<_>>(),
            [3, 2]
        );
    }
}
