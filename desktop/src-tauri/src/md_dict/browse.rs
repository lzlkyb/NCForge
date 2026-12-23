//! Read the physical Oracle schema and enrich it with published NC metadata.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use super::{Grid, Row};
use crate::md_dict_sql::literal;

pub const PAGE_SIZE: u32 = 50;
pub const LOOKUP_LIMIT: u32 = 500;
pub const KEYWORD_LIMIT: usize = 128;
pub const FIELD_LIMIT: u32 = 4096;
pub const CLASS_LIMIT: u32 = 200;
pub const REFERENCE_LIMIT: u32 = 500;
pub const CAPTURE_LIMIT: usize = 100;

pub const CATALOG_SQL: &str = "select s.dict_owner, c.table_name, c.column_name \
    from (select sys_context('USERENV','CURRENT_SCHEMA') dict_owner from dual) s \
    left join all_tab_columns c on c.owner=s.dict_owner \
      and c.table_name in ('MD_TABLE','MD_COLUMN','MD_ORMAP','MD_CLASS','MD_PROPERTY') \
      and c.column_name in ('ID','NAME','DISPLAYNAME','RESID','VERSIONTYPE','DR','INDUSTRY', \
          'TABLEID','COLUMNID','CLASSID','FULLCLASSNAME','ATTRIBUTEID','PROPERTYID','PKEY','DATATYPE')";

pub struct Catalog {
    pub owner: String,
    columns: BTreeSet<(String, String)>,
}

impl Catalog {
    pub fn read(grid: &Grid) -> Option<Self> {
        let owner = grid.iter().next()?.text("dict_owner").to_owned();
        if owner.is_empty() {
            return None;
        }
        let columns = grid
            .iter()
            .map(|r| {
                (
                    r.text("table_name").to_owned(),
                    r.text("column_name").to_owned(),
                )
            })
            .collect();
        Some(Self { owner, columns })
    }

    fn has(&self, table: &str, columns: &[&str]) -> bool {
        columns
            .iter()
            .all(|column| self.columns.iter().any(|(t, c)| t == table && c == column))
    }

    fn table_metadata(&self) -> bool {
        self.has(
            "MD_TABLE",
            &[
                "ID",
                "NAME",
                "DISPLAYNAME",
                "RESID",
                "VERSIONTYPE",
                "DR",
                "INDUSTRY",
            ],
        )
    }

    fn class_mapping(&self) -> bool {
        self.table_metadata()
            && self.has("MD_COLUMN", &["ID", "TABLEID", "DR"])
            && self.has("MD_ORMAP", &["COLUMNID", "CLASSID", "DR"])
            && self.has("MD_CLASS", &["ID", "NAME", "FULLCLASSNAME"])
    }

    fn class_active(&self) -> &'static str {
        if self.has("MD_CLASS", &["DR"]) {
            " and nvl(cl.dr,0)=0"
        } else {
            ""
        }
    }

    fn md(&self, table: &str) -> String {
        // Qualify subsequent reads with the schema captured on entry. A schema switch between
        // reads must never splice one schema's metadata into another schema's physical detail.
        format!("\"{}\".{table}", self.owner.replace('"', "\"\""))
    }

    fn objects(&self) -> String {
        let owner = literal(&self.owner);
        let from = "from all_tables o left join all_tab_comments tc on tc.owner=o.owner \
                    and tc.table_name=o.table_name and tc.table_type='TABLE'";
        if !self.table_metadata() {
            return format!(
                "select o.table_name name, tc.comments display_name, \
                cast(null as varchar2(128)) metadata_id, cast(null as varchar2(128)) resid \
                {from} where o.owner={owner}"
            );
        }
        let md_table = self.md("md_table");
        // NC publishes multiple versions of the same table; collapse by physical name before paging.
        format!(
            "select o.table_name name, nvl(trim(m.displayname),tc.comments) display_name, \
            m.id metadata_id, m.resid {from} \
            left join (select id, name, displayname, resid, row_number() over (\
                partition by upper(name) order by versiontype desc nulls last, id) rn \
                from {md_table} where nvl(dr,0)=0 and (industry in ('0','48') or industry is null)\
            ) m on m.rn=1 and o.table_name=upper(m.name) where o.owner={owner}"
        )
    }

    pub fn lookup_sql(&self, keyword: &str, offset: u32) -> String {
        let objects = self.objects();
        let end = offset + PAGE_SIZE + 1;
        let mut order = "d.name".to_owned();
        let mut filter = String::new();
        if !keyword.is_empty() {
            let k = format!("lower({})", literal(keyword));
            order = format!("case when lower(d.name)={k} then 0 else 1 end, d.name");
            filter = format!(
                "where (instr(lower(d.name),{k})>0 or instr(lower(d.display_name),{k})>0 \
                or instr(lower(d.metadata_id),{k})>0 or instr(lower(d.resid),{k})>0"
            );
            if self.class_mapping() {
                let mapping = self.class_from();
                filter.push_str(&format!(
                    " or exists (select 1 {mapping} \
                    and c.tableid=d.metadata_id and (instr(lower(cl.id),{k})>0 \
                        or instr(lower(cl.name),{k})>0 or instr(lower(cl.fullclassname),{k})>0))"
                ));
            }
            filter.push(')');
        }
        format!(
            "select name, display_name from (select d.name, d.display_name, \
            row_number() over (order by {order}) pos from ({objects}) d {filter}) \
            where pos>{offset} and pos<={end} order by pos"
        )
    }

    pub fn header_sql(&self, name: &str) -> String {
        format!(
            "select * from ({}) where name={}",
            self.objects(),
            literal(name)
        )
    }

    pub fn fields_sql(&self, name: &str, metadata_id: &str) -> String {
        let owner = literal(&self.owner);
        let name = literal(name);
        let mut label = "cc.comments".to_owned();
        let mut metadata = String::new();
        if !metadata_id.is_empty()
            && self.has(
                "MD_COLUMN",
                &["ID", "TABLEID", "NAME", "DISPLAYNAME", "VERSIONTYPE", "DR"],
            )
        {
            let table_id = literal(metadata_id);
            let md_column = self.md("md_column");
            label = format!("nvl(trim(m.displayname),{label})");
            metadata = format!(
                "left join (select name, displayname, row_number() over (\
                partition by upper(name) order by versiontype desc nulls last, id) rn \
                from {md_column} where tableid={table_id} and nvl(dr,0)=0\
            ) m on m.rn=1 and upper(m.name)=c.column_name"
            );
        }
        format!("select c.column_name name, c.data_type dtype, c.char_length clen, c.data_length blen, \
                c.data_precision prec, c.data_scale scale, {label} display_name \
            from all_tab_columns c left join all_col_comments cc on cc.owner=c.owner \
                and cc.table_name=c.table_name and cc.column_name=c.column_name {metadata} \
            where c.owner={owner} and c.table_name={name} order by c.column_id, c.column_name")
    }

    fn class_from(&self) -> String {
        let column = self.md("md_column");
        let mapping = self.md("md_ormap");
        let class = self.md("md_class");
        let active = self.class_active();
        format!(
            "from {column} c join {mapping} m on m.columnid=c.id \
            join {class} cl on cl.id=m.classid \
            where nvl(c.dr,0)=0 and nvl(m.dr,0)=0{active}"
        )
    }

    pub fn classes_sql(&self, metadata_id: &str) -> Option<String> {
        if metadata_id.is_empty() || !self.class_mapping() {
            return None;
        }
        Some(format!(
            "select distinct cl.id, cl.name, cl.fullclassname full_name {} \
            and c.tableid={} order by full_name, name, id",
            self.class_from(),
            literal(metadata_id)
        ))
    }

    pub fn foreign_keys_sql(&self, name: &str) -> String {
        let name = literal(name);
        let owner = literal(&self.owner);
        // Pair each column of a composite key by its position in the declared constraints.
        format!(
            "select f.table_name source_table, fc.column_name source_column, \
                p.table_name target_table, pc.column_name target_column \
            from all_constraints f \
            join all_constraints p on p.owner=f.r_owner and p.constraint_name=f.r_constraint_name \
            join all_cons_columns fc on fc.owner=f.owner and fc.constraint_name=f.constraint_name \
            join all_cons_columns pc on pc.owner=p.owner and pc.constraint_name=p.constraint_name \
                and pc.position=fc.position \
            join all_tables st on st.owner=f.owner and st.table_name=f.table_name \
            join all_tables tt on tt.owner=p.owner and tt.table_name=p.table_name \
            where f.constraint_type='R' and f.owner={owner} and p.owner=f.owner \
                and (f.table_name={name} or p.table_name={name}) \
            order by f.table_name, f.constraint_name, fc.position"
        )
    }

    pub fn nc_references_sql(&self, name: &str) -> Option<String> {
        if !self.class_mapping()
            || !self.has("MD_COLUMN", &["NAME", "PKEY"])
            || !self.has("MD_PROPERTY", &["ID", "DATATYPE", "DR"])
        {
            return None;
        }
        // The attribute column changes across NC versions. Only a known identifier may enter SQL.
        let attribute = ["ATTRIBUTEID", "PROPERTYID"]
            .into_iter()
            .find(|column| self.has("MD_ORMAP", &[*column]))?;
        let property = self.md("md_property");
        let class = self.md("md_class");
        let mapping = self.md("md_ormap");
        let column = self.md("md_column");
        let table = self.md("md_table");
        let owner = literal(&self.owner);
        let name = literal(name);
        let active = self.class_active();
        Some(format!(
            "select distinct st.table_name source_table, sc.column_name source_column, \
                tt.table_name target_table, tc.column_name target_column \
            from {property} p join {class} cl on cl.id=p.datatype \
            join {mapping} sm on sm.{attribute}=p.id join {column} smc on smc.id=sm.columnid \
            join {table} smt on smt.id=smc.tableid \
            join {mapping} tm on tm.classid=cl.id join {column} tmc on tmc.id=tm.columnid \
            join {table} tmt on tmt.id=tmc.tableid \
            join all_tables st on st.owner={owner} and st.table_name=upper(smt.name) \
            join all_tables tt on tt.owner=st.owner and tt.table_name=upper(tmt.name) \
            join all_tab_columns sc on sc.owner=st.owner and sc.table_name=st.table_name \
                and sc.column_name=upper(smc.name) \
            join all_tab_columns tc on tc.owner=tt.owner and tc.table_name=tt.table_name \
                and tc.column_name=upper(tmc.name) \
            where nvl(p.dr,0)=0{active} and nvl(sm.dr,0)=0 and nvl(tm.dr,0)=0 \
                and nvl(smc.dr,0)=0 and nvl(tmc.dr,0)=0 and nvl(smt.dr,0)=0 and nvl(tmt.dr,0)=0 \
                and (smt.industry in ('0','48') or smt.industry is null) \
                and (tmt.industry in ('0','48') or tmt.industry is null) \
                and upper(tmc.pkey) in ('Y','TRUE','1') \
                and not exists (select 1 from {column} otherkey where otherkey.tableid=tmc.tableid \
                    and upper(otherkey.name)<>upper(tmc.name) and nvl(otherkey.dr,0)=0 \
                    and upper(otherkey.pkey) in ('Y','TRUE','1')) \
                and (st.table_name={name} or tt.table_name={name}) \
            order by source_table, source_column, target_table, target_column"
        ))
    }
}

// @ts-mirror
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MdLookupHit {
    pub name: String,
    pub display_name: String,
}

// @ts-mirror
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MdLookupPage {
    pub tables: Vec<MdLookupHit>,
    pub next_offset: Option<u32>,
    pub truncated: bool,
}

impl MdLookupPage {
    pub fn read(grid: &Grid, offset: u32) -> Self {
        let has_more = grid.len() > PAGE_SIZE as usize;
        let next = offset + PAGE_SIZE;
        Self {
            tables: grid
                .iter()
                .take(PAGE_SIZE as usize)
                .map(|r| MdLookupHit {
                    name: r.text("name").to_owned(),
                    display_name: r.text("display_name").to_owned(),
                })
                .collect(),
            next_offset: (has_more && next < LOOKUP_LIMIT).then_some(next),
            truncated: has_more && next >= LOOKUP_LIMIT,
        }
    }
}

// @ts-mirror
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MdLookupField {
    pub name: String,
    pub display_name: String,
    #[serde(rename = "type")]
    pub type_name: String,
}

// @ts-mirror
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MdLookupClass {
    pub id: String,
    pub name: String,
    pub full_name: String,
}

// @ts-mirror
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MdLookupReferenceKind {
    #[serde(rename = "foreignKey")]
    ForeignKey,
    #[serde(rename = "ncClass")]
    NcClass,
}

// @ts-mirror
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MdLookupReference {
    pub source_table: String,
    pub source_column: String,
    pub target_table: String,
    pub target_column: String,
    pub kind: MdLookupReferenceKind,
}

// @ts-mirror
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MdLookupTable {
    pub name: String,
    pub display_name: String,
    pub schema: String,
    pub metadata_id: String,
    pub resid: String,
    pub classes: Vec<MdLookupClass>,
    pub fields: Vec<MdLookupField>,
    pub references: Vec<MdLookupReference>,
    pub notes: Vec<String>,
}

impl MdLookupTable {
    pub fn from_header(owner: &str, row: Row<'_>) -> Self {
        Self {
            name: row.text("name").to_owned(),
            display_name: row.text("display_name").to_owned(),
            schema: owner.to_owned(),
            metadata_id: row.text("metadata_id").to_owned(),
            resid: row.text("resid").to_owned(),
            classes: Vec::new(),
            fields: Vec::new(),
            references: Vec::new(),
            notes: Vec::new(),
        }
    }

    pub fn read_fields(&mut self, grid: &Grid) {
        self.fields = grid
            .iter()
            .map(|r| MdLookupField {
                type_name: oracle_type(&r),
                name: r.text("name").to_owned(),
                display_name: r.text("display_name").to_owned(),
            })
            .collect();
    }

    pub fn read_classes(&mut self, grid: &Grid) {
        self.classes = grid
            .iter()
            .take(CLASS_LIMIT as usize)
            .map(|r| MdLookupClass {
                id: r.text("id").to_owned(),
                name: r.text("name").to_owned(),
                full_name: r.text("full_name").to_owned(),
            })
            .collect();
    }

    pub fn read_references(&mut self, grid: &Grid, kind: MdLookupReferenceKind) {
        let mut seen: BTreeSet<_> = self
            .references
            .iter()
            .map(|r| {
                (
                    r.source_table.clone(),
                    r.source_column.clone(),
                    r.target_table.clone(),
                    r.target_column.clone(),
                )
            })
            .collect();
        for r in grid.iter().take(REFERENCE_LIMIT as usize) {
            let relation = MdLookupReference {
                source_table: r.text("source_table").to_owned(),
                source_column: r.text("source_column").to_owned(),
                target_table: r.text("target_table").to_owned(),
                target_column: r.text("target_column").to_owned(),
                kind,
            };
            if seen.insert((
                relation.source_table.clone(),
                relation.source_column.clone(),
                relation.target_table.clone(),
                relation.target_column.clone(),
            )) {
                self.references.push(relation);
            }
        }
    }
}

fn oracle_type(row: &Row<'_>) -> String {
    let kind = row.text("dtype");
    let length = match kind {
        "CHAR" | "NCHAR" | "VARCHAR2" | "NVARCHAR2" => row.num("clen"),
        "RAW" => row.num("blen"),
        _ => None,
    };
    if let Some(length) = length {
        return format!("{kind}({length})");
    }
    match (kind, row.num("prec"), row.num("scale")) {
        ("NUMBER", Some(p), Some(s)) if s != 0 => format!("NUMBER({p},{s})"),
        ("NUMBER" | "FLOAT", Some(p), _) => format!("{kind}({p})"),
        ("NUMBER", None, Some(s)) => format!("NUMBER(*,{s})"),
        _ => kind.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn catalog_keyword_is_literal_and_filtered_before_the_page_boundary() {
        let catalog = Catalog {
            owner: "NC\"DEV".into(),
            columns: BTreeSet::new(),
        };
        let sql = catalog.lookup_sql("test'_%", 50);
        assert!(sql.contains("'test''_%'"));
        assert!(sql.contains("instr(lower(d.name)"));
        assert!(sql.contains("where pos>50 and pos<=101 order by pos"));
        assert!(sql.contains("from all_tables"));
        assert!(!sql.contains("from md_table"));
        assert_eq!(catalog.md("md_class"), "\"NC\"\"DEV\".md_class");
    }

    #[test]
    fn classes_and_nc_references_follow_available_schema_columns() {
        let columns = [
            (
                "MD_TABLE",
                "ID NAME DISPLAYNAME RESID VERSIONTYPE DR INDUSTRY",
            ),
            ("MD_COLUMN", "ID TABLEID NAME DR PKEY"),
            ("MD_ORMAP", "COLUMNID CLASSID DR PROPERTYID"),
            ("MD_CLASS", "ID NAME FULLCLASSNAME"),
            ("MD_PROPERTY", "ID DATATYPE DR"),
        ]
        .into_iter()
        .flat_map(|(table, columns)| {
            columns
                .split_whitespace()
                .map(move |column| (table.to_owned(), column.to_owned()))
        })
        .collect();
        let catalog = Catalog {
            owner: "NC".into(),
            columns,
        };
        let lookup = catalog.lookup_sql("OrderVO", 0);
        assert!(lookup.contains("c.tableid=d.metadata_id"));
        assert!(lookup.contains("lower(cl.fullclassname)"));
        let references = catalog.nc_references_sql("ORDER").unwrap();
        assert!(references.contains("sm.PROPERTYID=p.id"));
        assert!(references.contains("cl.id=p.datatype"));
        assert!(references.contains("join all_tab_columns tc"));
        assert!(references.contains("st.table_name='ORDER' or tt.table_name='ORDER'"));
        assert!(catalog
            .foreign_keys_sql("ORDER")
            .contains("pc.position=fc.position"));
    }

    #[test]
    fn reference_rows_keep_both_directions_and_prefer_declared_keys_for_duplicates() {
        let header = Grid::parse(&json!({"columns":["NAME"],"rows":[["ORDER"]]})).unwrap();
        let mut table = MdLookupTable::from_header("NC", header.iter().next().unwrap());
        let foreign = Grid::parse(&json!({
            "columns":["SOURCE_TABLE","SOURCE_COLUMN","TARGET_TABLE","TARGET_COLUMN"],
            "rows":[["ORDER", "SUPPLIER", "SUPPLIER", "PK"]]
        }))
        .unwrap();
        let mapping = Grid::parse(&json!({
            "columns":["SOURCE_TABLE","SOURCE_COLUMN","TARGET_TABLE","TARGET_COLUMN"],
            "rows":[["ORDER", "SUPPLIER", "SUPPLIER", "PK"], ["ORDER_ITEM", "HEADER", "ORDER", "PK"]]
        })).unwrap();
        table.read_references(&foreign, MdLookupReferenceKind::ForeignKey);
        table.read_references(&mapping, MdLookupReferenceKind::NcClass);
        assert_eq!(table.references.len(), 2);
        assert_eq!(table.references[0].kind, MdLookupReferenceKind::ForeignKey);
        assert_eq!(table.references[1].source_table, "ORDER_ITEM");
    }

    #[test]
    fn final_lookup_page_reports_cap_instead_of_exposing_an_unbounded_offset() {
        let rows = (0..=PAGE_SIZE)
            .map(|i| json!([format!("T{i}"), ""]))
            .collect::<Vec<_>>();
        let grid = Grid::parse(&json!({"columns":["NAME","DISPLAY_NAME"],"rows":rows})).unwrap();
        let early = MdLookupPage::read(&grid, 0);
        assert_eq!(early.next_offset, Some(PAGE_SIZE));
        let last = MdLookupPage::read(&grid, LOOKUP_LIMIT - PAGE_SIZE);
        assert_eq!(last.tables.len(), PAGE_SIZE as usize);
        assert!(last.truncated);
        assert_eq!(last.next_offset, None);
    }
}
