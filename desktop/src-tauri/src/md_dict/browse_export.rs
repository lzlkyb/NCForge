//! Offline files are rendered from the displayed snapshot and never requery the database.

use std::collections::{HashMap, HashSet};
use std::fmt::Write;

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use sha2::{Digest, Sha256};

use super::browse::{
    MdLookupReference, MdLookupReferenceKind, MdLookupTable, CAPTURE_LIMIT, CLASS_LIMIT,
    FIELD_LIMIT, REFERENCE_LIMIT,
};
use crate::db_file_export::csv_field;

const SCRIPT: &str = include_str!("offline_dictionary.js");

// @ts-mirror request
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MdLookupExportDoc {
    pub source: String,
    pub generated: String,
    pub tables: Vec<MdLookupTable>,
}

impl MdLookupExportDoc {
    pub fn validate(&self) -> Result<(), &'static str> {
        let Some(first) = self.tables.first() else {
            return Err("打开至少一张表后再导出字典");
        };
        if self.tables.len() > CAPTURE_LIMIT
            || self.tables.iter().any(|t| {
                t.fields.len() > FIELD_LIMIT as usize
                    || t.classes.len() > CLASS_LIMIT as usize
                    || t.references.len() > 2 * REFERENCE_LIMIT as usize
            })
        {
            return Err("待导出的字典超过范围上限");
        }
        let mut names = HashSet::new();
        if self
            .tables
            .iter()
            .any(|t| t.schema != first.schema || !names.insert(&t.name))
        {
            return Err("一份字典必须收录同一 schema 中互不重复的表");
        }
        Ok(())
    }
}

pub fn to_csv(table: &MdLookupTable) -> String {
    let mut csv = String::from("\u{feff}字段名,数据库类型,中文名,引用对象\r\n");
    for field in &table.fields {
        let targets = outgoing(table, &field.name)
            .map(|r| format!("{}.{}", r.target_table, r.target_column))
            .collect::<Vec<_>>()
            .join(" / ");
        let cells = [&field.name, &field.type_name, &field.display_name, &targets]
            .into_iter()
            .map(|v| csv_field(v))
            .collect::<Vec<_>>()
            .join(",");
        writeln!(csv, "{cells}\r").expect("writing to String");
    }
    csv
}

pub fn to_html(doc: &MdLookupExportDoc) -> String {
    let hash = STANDARD.encode(Sha256::digest(SCRIPT));
    let ids: HashMap<&str, usize> = doc
        .tables
        .iter()
        .enumerate()
        .map(|(i, table)| (table.name.as_str(), i + 1))
        .collect();
    let schema = doc.tables.first().map(|t| t.schema.as_str()).unwrap_or("");
    let mut html = format!(
        r#"<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-{hash}'; base-uri 'none'; form-action 'none'">
<title>NCForge 离线数据字典</title>
<style>
:root{{color-scheme:light dark}} body{{background:Canvas;color:CanvasText;font:15px/1.6 system-ui,sans-serif;margin:2em auto;max-width:76em;padding:0 1em}}
input{{font:inherit;max-width:100%;padding:.35em .6em}} details{{border-bottom:1px solid GrayText;padding:.7em 0}}
summary{{cursor:pointer;font-weight:600}} details:target{{outline:2px solid Highlight;outline-offset:3px}}
code{{overflow-wrap:anywhere}} .fields{{overflow:auto}} table{{border-collapse:collapse;width:100%}}
th,td{{border-bottom:1px solid GrayText;padding:.4em .7em;text-align:start;vertical-align:top}}
th{{white-space:nowrap}} [hidden]{{display:none!important}}
</style></head><body><main>
<h1>NCForge 离线数据字典</h1>
<p>{source} · {schema} · {generated} · {count} 张表</p>
<label for="dictionary-search">搜索对象或字段</label> <input id="dictionary-search" type="search" autocomplete="off">
<p id="dictionary-empty" role="status" hidden>没有匹配的对象或字段。</p>
"#,
        source = escaped(&doc.source),
        schema = escaped(schema),
        generated = escaped(&doc.generated),
        count = doc.tables.len(),
    );
    for (idx, table) in doc.tables.iter().enumerate() {
        write_table(&mut html, idx + 1, table, &ids);
    }
    write!(html, "</main><script>{SCRIPT}</script></body></html>").expect("writing to String");
    html
}

fn write_table(html: &mut String, id: usize, table: &MdLookupTable, ids: &HashMap<&str, usize>) {
    write!(
        html,
        "<details id=\"table-{id}\"><summary><code>{}</code> {}</summary>",
        escaped(&table.name),
        escaped(&table.display_name)
    )
    .expect("writing to String");
    if !table.metadata_id.is_empty() || !table.resid.is_empty() {
        write!(
            html,
            "<p>元数据 <code>{}</code> <code>{}</code></p>",
            escaped(&table.metadata_id),
            escaped(&table.resid)
        )
        .expect("writing to String");
    }
    if !table.classes.is_empty() {
        html.push_str("<p>类名</p><ul>");
        for class in &table.classes {
            write!(
                html,
                "<li><code>{}</code> <code>{}</code> <code>{}</code></li>",
                escaped(&class.name),
                escaped(&class.full_name),
                escaped(&class.id)
            )
            .expect("writing to String");
        }
        html.push_str("</ul>");
    }
    for note in &table.notes {
        write!(html, "<p>{}</p>", escaped(note)).expect("writing to String");
    }
    html.push_str(
        "<div class=\"fields\"><table aria-label=\"字典字段\"><thead><tr>\
        <th scope=\"col\">字段名</th><th scope=\"col\">数据库类型</th><th scope=\"col\">中文名</th>\
        <th scope=\"col\">引用对象</th></tr></thead><tbody>",
    );
    for field in &table.fields {
        write!(
            html,
            "<tr><td><code>{}</code></td><td><code>{}</code></td><td>{}</td><td>",
            escaped(&field.name),
            escaped(&field.type_name),
            escaped(&field.display_name)
        )
        .expect("writing to String");
        let mut targets = outgoing(table, &field.name).peekable();
        if targets.peek().is_none() {
            html.push('—');
        }
        for (idx, reference) in targets.enumerate() {
            if idx != 0 {
                html.push_str(" / ");
            }
            write_endpoint(html, ids, &reference.target_table, &reference.target_column);
        }
        html.push_str("</td></tr>");
    }
    html.push_str("</tbody></table></div>");
    if !table.references.is_empty() {
        html.push_str("<h2>引用关系</h2><ul>");
        for reference in &table.references {
            html.push_str("<li>");
            write_endpoint(html, ids, &reference.source_table, &reference.source_column);
            html.push_str(" → ");
            write_endpoint(html, ids, &reference.target_table, &reference.target_column);
            let source = match reference.kind {
                MdLookupReferenceKind::ForeignKey => "数据库外键",
                MdLookupReferenceKind::NcClass => "NC 类引用",
            };
            write!(html, " · {source}</li>").expect("writing to String");
        }
        html.push_str("</ul>");
    }
    html.push_str("</details>\n");
}

fn write_endpoint(html: &mut String, ids: &HashMap<&str, usize>, table: &str, column: &str) {
    let text = format!("<code>{}.{}</code>", escaped(table), escaped(column));
    match ids.get(table) {
        Some(id) => write!(html, "<a href=\"#table-{id}\">{text}</a>").expect("writing to String"),
        None => html.push_str(&text),
    }
}

fn outgoing<'a>(
    table: &'a MdLookupTable,
    field: &'a str,
) -> impl Iterator<Item = &'a MdLookupReference> {
    table
        .references
        .iter()
        .filter(move |r| r.source_table == table.name && r.source_column == field)
}

fn escaped(text: &str) -> String {
    let mut html = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => html.push_str("&amp;"),
            '<' => html.push_str("&lt;"),
            '>' => html.push_str("&gt;"),
            '"' => html.push_str("&quot;"),
            '\'' => html.push_str("&#39;"),
            _ => html.push(c),
        }
    }
    html
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::md_dict::browse::{MdLookupClass, MdLookupField};

    fn fixture() -> MdLookupExportDoc {
        let source = "</script><img src=x onerror='fail()'>";
        let mut table = MdLookupTable {
            name: "T<\"1>".into(),
            display_name: source.into(),
            schema: "NC".into(),
            metadata_id: "<id&>".into(),
            resid: "res".into(),
            classes: vec![MdLookupClass {
                id: "1".into(),
                name: "订单VO".into(),
                full_name: "nc.OrderVO".into(),
            }],
            fields: vec![MdLookupField {
                name: "PK".into(),
                display_name: "=危险,值\n显示名".into(),
                type_name: "CHAR(20)".into(),
            }],
            references: Vec::new(),
            notes: vec![source.into()],
        };
        let mut other = table.clone();
        other.name = "VENDOR".into();
        table.references.push(MdLookupReference {
            source_table: table.name.clone(),
            source_column: "PK".into(),
            target_table: other.name.clone(),
            target_column: "PK".into(),
            kind: MdLookupReferenceKind::ForeignKey,
        });
        table.references.push(MdLookupReference {
            source_table: "MISSING".into(),
            source_column: "ID".into(),
            target_table: table.name.clone(),
            target_column: "PK".into(),
            kind: MdLookupReferenceKind::NcClass,
        });
        MdLookupExportDoc {
            source: source.into(),
            generated: "2026-12-10 12:00".into(),
            tables: vec![table, other],
        }
    }

    #[test]
    fn offline_html_is_self_contained_and_only_links_captured_tables() {
        let doc = fixture();
        assert!(doc.validate().is_ok());
        let html = to_html(&doc);
        assert!(html.starts_with("<!doctype html>"));
        assert!(html.contains("Content-Security-Policy"));
        assert!(html.contains(&format!(
            "'sha256-{}'",
            STANDARD.encode(Sha256::digest(SCRIPT))
        )));
        assert!(html.contains("type=\"search\""));
        assert_eq!(html.matches("<script>").count(), 1);
        assert_eq!(html.matches("</script>").count(), 1);
        assert!(!html.contains("<img "));
        assert!(html.contains("&lt;/script&gt;&lt;img src=x onerror=&#39;fail()&#39;&gt;"));
        assert!(html.contains("T&lt;&quot;1&gt;"));
        assert!(html.contains("href=\"#table-2\"><code>VENDOR.PK</code></a>"));
        assert!(html.contains("<li><code>MISSING.ID</code> →"));
    }

    #[test]
    fn csv_quotes_business_text_guards_formulas_and_matches_outgoing_fields() {
        let doc = fixture();
        let csv = to_csv(&doc.tables[0]);
        assert!(csv.starts_with("\u{feff}字段名,数据库类型,中文名,引用对象\r\n"));
        assert!(csv.contains("\"'=危险,值\n显示名\",VENDOR.PK\r\n"));
        assert!(!csv.contains("MISSING.ID"));
    }
}
