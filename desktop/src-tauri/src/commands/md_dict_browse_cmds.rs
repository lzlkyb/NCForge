//! Oracle catalog browsing and offline export for the data dictionary workspace.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use tauri::State;

use crate::app_error::AppError;
use crate::db_engine::EngineHandle;
use crate::md_dict::browse::{
    Catalog, MdLookupPage, MdLookupReferenceKind, MdLookupTable, CATALOG_SQL, CLASS_LIMIT,
    FIELD_LIMIT, KEYWORD_LIMIT, LOOKUP_LIMIT, PAGE_SIZE, REFERENCE_LIMIT,
};
use crate::md_dict::browse_export::{self, MdLookupExportDoc};
use crate::md_dict::Grid;
use crate::state::AppState;

use super::db_cmds::call;
use super::md_dict_cmds::{resolve, write_dict_file, ExportOut};

const T_LOOKUP: Duration = Duration::from_secs(25);
static NEXT_LOOKUP_RESULT: AtomicU64 = AtomicU64::new(1);

async fn browse_query(
    engine: &Arc<EngineHandle>,
    sql: String,
    limit: u32,
    required: &[&str],
) -> Result<Grid, AppError> {
    let sql = format!("select * from ({sql}) where rownum<={limit}");
    let result_id = format!(
        "nc-md-lookup-{}",
        NEXT_LOOKUP_RESULT.fetch_add(1, Ordering::Relaxed)
    );
    // A named result leaves the saved session's SQL-console pagination cursor alone.
    let out = call(
        engine.clone(),
        "exec",
        vec![
            sql,
            limit.to_string(),
            "20".into(),
            "false".into(),
            result_id.clone(),
        ],
        T_LOOKUP,
    )
    .await
    .map_err(browse_connection_error)?;
    if out["hasMore"].as_bool() == Some(true) {
        // The SQL itself is bounded. A cursor here means the driver's own result budget was hit.
        let _ = call(engine.clone(), "closeResult", vec![result_id], T_LOOKUP).await;
        return Err(AppError::data(
            "mdDict.truncated",
            "查询结果超过数据库驱动的返回上限",
        ));
    }
    let grid = Grid::parse(&out).map_err(|e| AppError::data("mdDict.queryShape", e))?;
    if let Some(column) = required.iter().find(|name| !grid.has(name)) {
        return Err(AppError::data(
            "mdDict.queryShape",
            format!("查询结果缺少字段 {column}"),
        ));
    }
    Ok(grid)
}

fn browse_connection_error(error: String) -> AppError {
    let (code, message) = error.split_once('|').unwrap_or(("", error.as_str()));
    match code {
        "not-connected" | "session-lost" | "timeout" | "unreachable" => {
            AppError::unavailable("mdDict.connection", message)
        }
        _ => AppError::data("mdDict.query", message),
    }
}

async fn lookup_catalog(
    state: &Arc<AppState>,
    id: &str,
    schema: Option<&str>,
) -> Result<(Arc<EngineHandle>, Catalog), AppError> {
    if id.trim().is_empty() {
        return Err(AppError::input(
            "mdDict.connectionRequired",
            "请先在数据库页连接一个已保存的数据库",
        ));
    }
    let (engine, _, _) = resolve(state, Some(id))
        .await
        .map_err(browse_connection_error)?;
    let grid = browse_query(
        &engine,
        CATALOG_SQL.into(),
        1000,
        &["dict_owner", "table_name", "column_name"],
    )
    .await?;
    let catalog = Catalog::read(&grid)
        .ok_or_else(|| AppError::data("mdDict.queryShape", "未读取到当前 schema"))?;
    if schema.is_some_and(|s| !s.is_empty() && s != catalog.owner) {
        return Err(AppError::input(
            "mdDict.schemaChanged",
            "当前 schema 已切换，请重新查询",
        ));
    }
    Ok((engine, catalog))
}

/// Page through actual tables in the saved connection's current schema.
#[tauri::command]
pub async fn nc_md_lookup(
    state: State<'_, Arc<AppState>>,
    id: String,
    schema: Option<String>,
    keyword: String,
    offset: u32,
) -> Result<MdLookupPage, AppError> {
    let keyword = keyword.trim();
    if keyword.chars().count() > KEYWORD_LIMIT
        || keyword.contains('\0')
        || offset >= LOOKUP_LIMIT
        || !offset.is_multiple_of(PAGE_SIZE)
    {
        return Err(AppError::input(
            "mdDict.lookupRange",
            "查表关键词或分页超出允许范围",
        ));
    }
    let (engine, catalog) = lookup_catalog(&state, &id, schema.as_deref()).await?;
    let grid = browse_query(
        &engine,
        catalog.lookup_sql(keyword, offset),
        PAGE_SIZE + 1,
        &["name", "display_name"],
    )
    .await?;
    Ok(MdLookupPage::read(&grid, offset))
}

const REFERENCE_COLUMNS: &[&str] = &[
    "source_table",
    "source_column",
    "target_table",
    "target_column",
];

/// Read one physical table by its exact catalog name, plus available NC labels and references.
#[tauri::command]
pub async fn nc_md_lookup_table(
    state: State<'_, Arc<AppState>>,
    id: String,
    schema: Option<String>,
    name: String,
) -> Result<MdLookupTable, AppError> {
    if name.is_empty() || name.len() > 128 || name.contains('\0') {
        return Err(AppError::input("mdDict.invalidTable", "表名无效"));
    }
    let (engine, catalog) = lookup_catalog(&state, &id, schema.as_deref()).await?;
    let header = browse_query(
        &engine,
        catalog.header_sql(&name),
        1,
        &["name", "display_name", "metadata_id", "resid"],
    )
    .await?;
    let row = header.iter().next().ok_or_else(|| {
        AppError::data(
            "mdDict.tableMissing",
            format!("当前 schema 中没有表 {name}"),
        )
    })?;
    let mut table = MdLookupTable::from_header(&catalog.owner, row);
    let fields = browse_query(
        &engine,
        catalog.fields_sql(&name, &table.metadata_id),
        FIELD_LIMIT + 1,
        &[
            "name",
            "dtype",
            "display_name",
            "clen",
            "blen",
            "prec",
            "scale",
        ],
    )
    .await?;
    if fields.len() > FIELD_LIMIT as usize {
        return Err(AppError::data(
            "mdDict.truncated",
            format!("表字段超过 {FIELD_LIMIT} 列"),
        ));
    }
    table.read_fields(&fields);
    if let Some(sql) = catalog.classes_sql(&table.metadata_id) {
        match browse_query(&engine, sql, CLASS_LIMIT + 1, &["id", "name", "full_name"]).await {
            Ok(grid) => {
                table.read_classes(&grid);
                if grid.len() > CLASS_LIMIT as usize {
                    table.notes.push(format!("只显示前 {CLASS_LIMIT} 个映射类"));
                }
            }
            Err(e) => table.notes.push(format!("NC 类名读取失败：{e}")),
        }
    }
    for (kind, sql, label) in [
        (
            MdLookupReferenceKind::ForeignKey,
            Some(catalog.foreign_keys_sql(&name)),
            "数据库外键",
        ),
        (
            MdLookupReferenceKind::NcClass,
            catalog.nc_references_sql(&name),
            "NC 类引用",
        ),
    ] {
        if let Some(sql) = sql {
            match browse_query(&engine, sql, REFERENCE_LIMIT + 1, REFERENCE_COLUMNS).await {
                Ok(grid) => {
                    table.read_references(&grid, kind);
                    if grid.len() > REFERENCE_LIMIT as usize {
                        table
                            .notes
                            .push(format!("{label}只显示前 {REFERENCE_LIMIT} 条"));
                    }
                }
                Err(e) => table.notes.push(format!("{label}读取失败：{e}")),
            }
        }
    }
    Ok(table)
}

/// Save a single table's visible fields or a searchable standalone HTML snapshot.
#[tauri::command]
pub async fn nc_md_lookup_export(
    state: State<'_, Arc<AppState>>,
    doc: MdLookupExportDoc,
    format: String,
) -> Result<ExportOut, AppError> {
    doc.validate()
        .map_err(|e| AppError::input("mdDict.exportRange", e))?;
    let dir = super::db_export_cmds::export_dir(&state);
    tauri::async_runtime::spawn_blocking(move || {
        let (scope, text) = match (format.as_str(), doc.tables.as_slice()) {
            ("csv", [table]) => (table.name.clone(), browse_export::to_csv(table)),
            ("html", tables) => (
                format!("离线-{}张表", tables.len()),
                browse_export::to_html(&doc),
            ),
            _ => {
                return Err(AppError::input(
                    "mdDict.exportFormat",
                    "请选择单表 CSV 或离线 HTML 字典",
                ))
            }
        };
        write_dict_file(&dir, &scope, &doc.generated, &format, &text)
            .map_err(|e| AppError::env("mdDict.exportFile", e))
    })
    .await
    .map_err(|e| AppError::internal("mdDict.exportTask", e.to_string()))?
}
