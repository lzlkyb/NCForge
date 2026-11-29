use super::{ColumnPair, TransferPlan};
use crate::sql_export::literal;

/// 一行的 `values (...)`。单行与批量共用，保证两处字面量规则一致。
fn insert_values(plan: &TransferPlan, row: &[Option<String>]) -> String {
    plan.pairs
        .iter()
        .enumerate()
        .map(|(i, p)| match row.get(i).and_then(|v| v.as_deref()) {
            // 空串在 Oracle 里就是 NULL，显式写 null 更诚实
            Some(s) if !s.is_empty() => literal(Some(s), &p.ty),
            _ => "null".to_string(),
        })
        .collect::<Vec<_>>()
        .join(", ")
}

/// 一条 insert。值按目标列类型走 `literal`，与导入/导出同一套日期与数字写法。
pub(super) fn insert_sql(target: &str, plan: &TransferPlan, row: &[Option<String>]) -> String {
    let cols: Vec<String> = plan.pairs.iter().map(|p| ident(&p.to)).collect();
    format!(
        "insert into {target} ({}) values ({})",
        cols.join(", "),
        insert_values(plan, row)
    )
}

/// 多行合成一条 `INSERT ALL`；空切片返回 `None`。
///
/// 用 `INSERT ALL ... SELECT 1 FROM DUAL` 而不是多值 `VALUES`：Oracle 23c 才支持后者，
/// 现场多为 11g/12c/19c。
pub(super) fn insert_sql_all(
    target: &str,
    plan: &TransferPlan,
    rows: &[Vec<Option<String>>],
) -> Option<String> {
    if rows.is_empty() {
        return None;
    }
    let cols: Vec<String> = plan.pairs.iter().map(|p| ident(&p.to)).collect();
    let cols = cols.join(", ");
    let mut sql = String::from("insert all");
    for row in rows {
        sql.push_str(&format!(
            " into {target} ({cols}) values ({})",
            insert_values(plan, row)
        ));
    }
    sql.push_str(" select 1 from dual");
    Some(sql)
}

/// 过滤条件只拼在 `where` 后面，所以分号必须挡掉（多语句），DML 开头也挡掉
/// ——这不是安全边界（源会话只读、账号权限才是），而是别让人把 `delete` 手滑贴进来。
pub(super) fn check_filter(filter: &str) -> Result<(), String> {
    if filter.contains(';') {
        return Err("过滤条件里不能有分号（只支持单个 where 表达式）".to_string());
    }
    let head = filter.trim_start().to_ascii_lowercase();
    for kw in [
        "delete ",
        "update ",
        "insert ",
        "drop ",
        "truncate ",
        "alter ",
        "commit",
        "rollback",
    ] {
        if head.starts_with(kw) {
            return Err("过滤条件只能是 where 表达式，不能是另一条语句".to_string());
        }
    }
    Ok(())
}

/// 两侧列清单求交：按列名（大小写不敏感）配对，顺序跟源表。
pub(super) fn plan_pairs(src: &[(String, String)], dst: &[(String, String)]) -> TransferPlan {
    let mut pairs = Vec::new();
    let mut skipped = Vec::new();
    let mut lobs = Vec::new();
    for (name, ty) in src {
        match dst.iter().find(|(n, _)| n.eq_ignore_ascii_case(name)) {
            Some((to, dst_ty)) => {
                if is_lob(ty) {
                    lobs.push(name.clone());
                }
                pairs.push(ColumnPair {
                    from: name.clone(),
                    to: to.clone(),
                    ty: dst_ty.clone(),
                });
            }
            None => skipped.push(name.clone()),
        }
    }
    let extra = dst
        .iter()
        .filter(|(n, _)| !src.iter().any(|(s, _)| s.eq_ignore_ascii_case(n)))
        .map(|(n, _)| n.clone())
        .collect();
    TransferPlan {
        pairs,
        skipped,
        extra,
        lobs,
    }
}

fn is_lob(ty: &str) -> bool {
    let t = ty.trim().to_ascii_uppercase();
    matches!(
        t.as_str(),
        "CLOB" | "NCLOB" | "BLOB" | "LONG" | "LONG RAW" | "XMLTYPE"
    )
}

/// 标识符加双引号（表里存的都是大写，加引号正好对上；内部引号翻倍防拼断）。
pub(super) fn ident(raw: &str) -> String {
    format!("\"{}\"", raw.trim().replace('"', "\"\""))
}

pub(super) fn text_of(v: &serde_json::Value) -> Option<String> {
    match v {
        serde_json::Value::Null => None,
        serde_json::Value::String(s) => Some(s.clone()),
        serde_json::Value::Number(n) => Some(n.to_string()),
        serde_json::Value::Bool(b) => Some(b.to_string()),
        other => Some(other.to_string()),
    }
}
