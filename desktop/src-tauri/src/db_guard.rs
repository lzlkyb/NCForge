//! 危险语句守卫：没有 WHERE 的 `UPDATE` / `DELETE`，以及不可逆的 `DROP` / `TRUNCATE`。
//!
//! **为什么在后端再判一遍**（2026-11-28 对标 DBX 的结论）：前端 `lib/sqlDanger.ts`
//! 的闸门挂在 `runStatements` 上，只要新开一条执行路径（`.sql` 回放、批量导入、
//! 脚本执行、将来的命令）不走那个函数，就完全没有守卫。前端负责「弹框问人」，
//! 后端负责「不可绕过」——两层都要有，不能只靠人记得传 `dangerConfirmed`。
//!
//! ## 口径必须与前端一致
//!
//! 判定逻辑是 `desktop/src/lib/sqlDanger.ts` 的移植，**规则逐条对齐**：
//! 1. 只有**顶层 WHERE**（括号深度 0）算数；子查询里的 WHERE 不算。
//!    `update t set x=(select y from s where s.id=1)` 整表更新，必须拦。
//! 2. `WHERE 1=1` 等同于没有 WHERE（按布尔结构判：任一 OR 分支全为恒真原子）。
//! 3. `DROP` / `TRUNCATE` 只告警不拦（`advisory`）——删表多半是故意的，
//!    拦下来只是训练用户点确认；而 DML 漏写 WHERE 基本都是手滑。
//! 4. PL/SQL 块里的 DML 不做静态判定（过程式代码，猜错会误拦正常脚本）。
//!
//! 因此**别在这里改口径**：改之前先改前端，再跑
//! `tests/fixtures/sql-danger.json`（前后端共用同一份用例）。
//!
//! ## 已知边界（与前端同）
//!
//! 字面量比较只认「三个 token、中间是 `=`、两侧常量且值相等」。`-1 = -1`
//! 这类带符号的写法两边都会被拆成多 token，判不出来 —— 方向是**保守放过**，
//! 不会误拦正常语句。

/// 命中的危险类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DangerKind {
    /// 没有（有效）WHERE 的 `UPDATE`。
    UpdateAll,
    /// 没有（有效）WHERE 的 `DELETE`。
    DeleteAll,
    /// `DROP`：只告警。
    Drop,
    /// `TRUNCATE`：只告警。
    Truncate,
}

impl DangerKind {
    pub fn as_str(self) -> &'static str {
        match self {
            DangerKind::UpdateAll => "update-all",
            DangerKind::DeleteAll => "delete-all",
            DangerKind::Drop => "drop",
            DangerKind::Truncate => "truncate",
        }
    }
}

/// 一条命中。`table` 是原样写法（可能带 schema 或别名），只用于提示。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DangerHit {
    pub kind: DangerKind,
    /// 语句动词，显示用。
    pub verb: String,
    pub table: String,
    /// `true` = 只提醒不拦截（DROP / TRUNCATE）。
    pub advisory: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TokKind {
    Word,
    Num,
    /// 字符串字面量。`text` 是**去引号后**的原样内容（与前端 `constValue` 一致，不做转义还原）。
    Str,
    Punct,
}

#[derive(Debug, Clone)]
struct Tok {
    kind: TokKind,
    text: String,
}

/// 有效 token + 括号深度（该 token **之前**已打开的括号数）。
struct Sig {
    tok: Tok,
    depth: usize,
}

/// 词法：只保留判定需要的部分，注释与空白直接丢弃。
///
/// 与 `sqlLex.ts` 的差别仅在「不需要的 token 种类」——空白、注释前端也能产出，
/// 但这里一开始就不入表，后面的下标/深度计算因此更简单。
fn tokenize(sql: &str) -> Vec<Sig> {
    let b: Vec<char> = sql.chars().collect();
    let n = b.len();
    let mut out: Vec<Sig> = Vec::new();
    let mut depth = 0usize;
    let mut i = 0usize;
    let ident = |c: char| c.is_alphanumeric() || matches!(c, '_' | '$' | '#');

    while i < n {
        let c = b[i];
        if c.is_whitespace() {
            i += 1;
            continue;
        }
        // 行注释：`--` 到行尾。
        if c == '-' && i + 1 < n && b[i + 1] == '-' {
            while i < n && b[i] != '\n' {
                i += 1;
            }
            continue;
        }
        // 块注释：`/* … */`；不闭合就吃到结尾（Oracle 会自己报错，不由我们猜）。
        if c == '/' && i + 1 < n && b[i + 1] == '*' {
            i += 2;
            while i + 1 < n && !(b[i] == '*' && b[i + 1] == '/') {
                i += 1;
            }
            i = (i + 2).min(n);
            continue;
        }
        // Oracle q-quote：`q'[it's]'`。内部单引号不是结束符 —— 漏了这条，
        // `q'[it's for update]'` 会被切碎，后面的关键字判定全错。
        let q = crate::db_rust::q_quote_end(&b, i);
        if q > i {
            // 内部内容：`q` `'` open ... close `'` ⇒ 从 i+3 到 q-2。
            let inner: String = b[(i + 3).min(n)..q.saturating_sub(2).max((i + 3).min(n))]
                .iter()
                .collect();
            out.push(Sig {
                tok: Tok {
                    kind: TokKind::Str,
                    text: inner,
                },
                depth,
            });
            i = q;
            continue;
        }
        if c == '\'' {
            i += 1;
            let inner_start = i;
            loop {
                if i >= n {
                    break;
                }
                if b[i] == '\'' {
                    if i + 1 < n && b[i + 1] == '\'' {
                        // `''` 转义：原样保留（前端也不还原）。
                        i += 2;
                        continue;
                    }
                    break;
                }
                i += 1;
            }
            let inner_end = i;
            if i < n {
                i += 1;
            }
            out.push(Sig {
                tok: Tok {
                    kind: TokKind::Str,
                    text: b[inner_start..inner_end].iter().collect(),
                },
                depth,
            });
            continue;
        }
        // 双引号：Oracle 里是标识符，但前端把 `"x"` 当字符串常量处理，口径跟它走。
        if c == '"' {
            i += 1;
            let inner_start = i;
            while i < n && b[i] != '"' {
                i += 1;
            }
            let inner_end = i;
            if i < n {
                i += 1;
            }
            out.push(Sig {
                tok: Tok {
                    kind: TokKind::Str,
                    text: b[inner_start..inner_end].iter().collect(),
                },
                depth,
            });
            continue;
        }
        if c.is_ascii_digit() {
            let digits_start = i;
            while i < n && (b[i].is_ascii_digit() || b[i] == '.') {
                i += 1;
            }
            out.push(Sig {
                tok: Tok {
                    kind: TokKind::Num,
                    text: b[digits_start..i].iter().collect(),
                },
                depth,
            });
            continue;
        }
        if ident(c) {
            let word_start = i;
            while i < n && ident(b[i]) {
                i += 1;
            }
            out.push(Sig {
                tok: Tok {
                    kind: TokKind::Word,
                    text: b[word_start..i].iter().collect(),
                },
                depth,
            });
            continue;
        }
        // 其他单字符。`)` 先出层再记录：收尾括号与它的 `(` 同层。
        if c == ')' {
            depth = depth.saturating_sub(1);
        }
        out.push(Sig {
            tok: Tok {
                kind: TokKind::Punct,
                text: c.to_string(),
            },
            depth,
        });
        if c == '(' {
            depth += 1;
        }
        i += 1;
    }
    out
}

fn upper(t: &Tok) -> String {
    t.text.to_uppercase()
}

/// 顶层（深度 0）第一个匹配 `word` 的下标。
fn top_level(list: &[Sig], word: &str, from: usize) -> Option<usize> {
    (from..list.len()).find(|&i| list[i].depth == 0 && upper(&list[i].tok) == word)
}

/// 表引用：从 `from` 起按 token 重建（`scott.t`、`t 别名`）。
///
/// **不能直接切原文**：`delete from t -- where id=1` 会把注释整段带进表名，
/// 拼出的 COUNT 就成了 `select count(*) from t -- where id=1`（后半句被注释掉）。
/// 别名要保留 —— 前端拿它拼 `select count(*) from t m` 是合法的。
fn table_ref(list: &[Sig], from: usize, until: usize) -> String {
    let mut out = String::new();
    let mut prev_dot = false;
    for item in &list[from.min(list.len())..until.min(list.len())] {
        let t = &item.tok;
        if t.text == "." {
            out.push('.');
            prev_dot = true;
            continue;
        }
        if matches!(t.kind, TokKind::Word | TokKind::Str) {
            if !out.is_empty() && !prev_dot {
                out.push(' ');
            }
            out.push_str(&t.text);
            prev_dot = false;
            continue;
        }
        break;
    }
    out.trim().to_string()
}

/// WHERE 之后到语句结尾（或 `RETURNING` / `INTO`）的有效 token。
fn where_tokens(list: &[Sig], where_idx: usize) -> Vec<&Tok> {
    let mut out = Vec::new();
    for item in &list[where_idx + 1..] {
        if item.depth == 0 {
            let u = upper(&item.tok);
            if u == "RETURNING" || u == "INTO" {
                break;
            }
        }
        out.push(&item.tok);
    }
    while out.last().is_some_and(|t| t.text == ";") {
        out.pop();
    }
    out
}

/// 常量字面量的值；不是常量返回 None。
fn const_value(t: &Tok) -> Option<&str> {
    match t.kind {
        TokKind::Num | TokKind::Str => Some(t.text.as_str()),
        _ => None,
    }
}

/// 单个原子是否恒真：`1=1` / `'a' = 'a'`。
fn atom_always_true(tokens: &[&Tok]) -> bool {
    if tokens.len() != 3 || tokens[1].text != "=" {
        return false;
    }
    match (const_value(tokens[0]), const_value(tokens[2])) {
        (Some(a), Some(b)) => a == b,
        _ => false,
    }
}

fn split_on<'a>(tokens: &[&'a Tok], word: &str) -> Vec<Vec<&'a Tok>> {
    let mut out: Vec<Vec<&Tok>> = vec![Vec::new()];
    for t in tokens {
        if upper(t) == word {
            out.push(Vec::new());
        } else if let Some(last) = out.last_mut() {
            last.push(t);
        }
    }
    out
}

/// 只写了 `1=1` 的 WHERE —— 等于没有条件。
///
/// 按**布尔结构**判而不是「恰好 3 个 token」：`1=1 AND 1=1`、`1=1 OR id=5`
/// 都等于全表。带括号时退回最保守口径（只认单个恒真原子），因为括号会改变
/// 优先级，去掉再拆会把 `(1=1 OR x=1) AND y=2` 误判成无条件。
fn tautology(tokens: &[&Tok]) -> bool {
    if tokens.is_empty() {
        return false;
    }
    let flat: Vec<&Tok> = tokens
        .iter()
        .copied()
        .filter(|t| t.text != "(" && t.text != ")")
        .collect();
    if flat.is_empty() {
        return false;
    }
    if flat.len() != tokens.len() {
        return atom_always_true(&flat);
    }
    split_on(&flat, "OR").iter().any(|group| {
        let atoms = split_on(group, "AND");
        !atoms.is_empty() && atoms.iter().all(|a| atom_always_true(a))
    })
}

/// WHERE 缺省或只有占位条件 ⇒ 这条语句动整张表。
fn all_rows(list: &[Sig], where_idx: Option<usize>) -> bool {
    match where_idx {
        None => true,
        Some(i) => tautology(&where_tokens(list, i)),
    }
}

/// 检查一条语句。`None` = 不危险（或识别不出，保守放过）。
pub fn guard_statement(sql: &str) -> Option<DangerHit> {
    let list = tokenize(sql);
    let first = list.first()?;
    let verb = upper(&first.tok);

    match verb.as_str() {
        "UPDATE" => {
            // `update (select ...)` 可更新视图：认不出目标表就放过，不猜。
            if list.get(1).is_some_and(|s| s.tok.text == "(") {
                return None;
            }
            let set_idx = top_level(&list, "SET", 1)?;
            let where_idx = top_level(&list, "WHERE", set_idx + 1);
            if !all_rows(&list, where_idx) {
                return None;
            }
            let table = table_ref(&list, 1, set_idx);
            if table.is_empty() {
                return None;
            }
            Some(DangerHit {
                kind: DangerKind::UpdateAll,
                verb,
                table,
                advisory: false,
            })
        }
        "DELETE" => {
            let from_idx = top_level(&list, "FROM", 1)?;
            if from_idx + 1 >= list.len() {
                return None;
            }
            let where_idx = top_level(&list, "WHERE", from_idx + 1);
            if !all_rows(&list, where_idx) {
                return None;
            }
            let stop = where_idx.unwrap_or(list.len());
            let table = table_ref(&list, from_idx + 1, stop);
            if table.is_empty() {
                return None;
            }
            Some(DangerHit {
                kind: DangerKind::DeleteAll,
                verb,
                table,
                advisory: false,
            })
        }
        "TRUNCATE" | "DROP" => {
            const OBJECT_WORDS: [&str; 9] = [
                "TABLE",
                "VIEW",
                "INDEX",
                "SEQUENCE",
                "TRIGGER",
                "PROCEDURE",
                "FUNCTION",
                "PACKAGE",
                "TYPE",
            ];
            let mut at = 1;
            while at < list.len() && OBJECT_WORDS.contains(&upper(&list[at].tok).as_str()) {
                at += 1;
            }
            if at >= list.len() || list[at].depth != 0 {
                return None;
            }
            let table = table_ref(&list, at, list.len());
            if table.is_empty() {
                return None;
            }
            let kind = if verb == "DROP" {
                DangerKind::Drop
            } else {
                DangerKind::Truncate
            };
            Some(DangerHit {
                kind,
                verb,
                table,
                advisory: true,
            })
        }
        _ => None,
    }
}

/// 这条语句在生产连接上是否必须拦下。
///
/// 只拦**不可逆且不可恢复**的那一类：无 WHERE 的 UPDATE / DELETE。
/// `DROP` / `TRUNCATE` 返回 false —— 它们由前端提示，后端拦下来只会变成
/// 「点确认训练」，用户学会闭眼点。
pub fn must_block_on_prod(hit: &DangerHit) -> bool {
    !hit.advisory
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hit(sql: &str) -> Option<DangerHit> {
        guard_statement(sql)
    }

    #[test]
    fn 无_where_的_update_要拦() {
        let h = hit("update po_order set flag = 1").expect("应命中");
        assert_eq!(h.kind, DangerKind::UpdateAll);
        assert!(!h.advisory);
        assert_eq!(h.table, "po_order");
        // 生产库上这一类必须硬拦；advisory 的才放行。
        assert!(must_block_on_prod(&h));
    }

    #[test]
    fn 子查询里的_where_不算数() {
        // 整表更新，子查询里的 WHERE 属于子查询。
        let h = hit("update t set x = (select y from s where s.id = 1)").expect("应命中");
        assert_eq!(h.kind, DangerKind::UpdateAll);
    }

    #[test]
    fn 有顶层_where_就放过() {
        assert!(hit("update t set x = 1 where id = 2").is_none());
        assert!(hit("delete from t where id = 2").is_none());
    }

    #[test]
    fn 占位条件等同没有_where() {
        assert!(hit("delete from t where 1 = 1").is_some());
        assert!(hit("delete from t where 1=1 and 1=1").is_some());
        assert!(hit("delete from t where 1=1 or id=5").is_some());
        // 括号里混了真实条件时保守放过。
        assert!(hit("delete from t where (1=1 or x=1) and y=2").is_none());
    }

    #[test]
    fn 注释里的_where_不算数() {
        assert!(hit("delete from t -- where id=1").is_some());
        assert!(hit("delete from t /* where id=1 */").is_some());
    }

    #[test]
    fn 字符串里的关键字不算数() {
        // 字面量里的 delete/where 不能被当成语句结构。
        assert!(hit("delete from t where name = 'where id=1'").is_none());
    }

    #[test]
    fn drop_与_truncate_只告警() {
        let d = hit("drop table po_order").expect("应命中");
        assert!(d.advisory);
        assert_eq!(d.table, "po_order");
        assert!(!must_block_on_prod(&d));

        let t = hit("truncate table po_order").expect("应命中");
        assert!(t.advisory);
        assert_eq!(t.table, "po_order");
    }

    #[test]
    fn 非_dml_不命中() {
        assert!(hit("select * from t").is_none());
        assert!(hit("insert into t values (1)").is_none());
        assert!(hit("").is_none());
    }

    #[test]
    fn 可更新视图不猜() {
        assert!(hit("update (select * from t) set x = 1").is_none());
    }

    #[test]
    fn 无_where_的_delete_要拦() {
        let h = hit("delete from po_order").expect("应命中");
        assert_eq!(h.kind, DangerKind::DeleteAll);
        assert_eq!(h.table, "po_order");
    }

    /// 前后端共用同一份用例（`desktop/fixtures/sql-danger.json`）。
    ///
    /// 这是防漂移的关键：`db_guard.rs` 是 `sqlDanger.ts` 的移植，两边各判一次，
    /// 但**判定必须完全一致** —— 否则前端弹了框、后端却不拦（或反过来），
    /// 用户看到的行为会随执行入口而变。
    #[test]
    fn fixture_前后端口径一致() {
        let raw = include_str!("../../fixtures/sql-danger.json");
        let doc: serde_json::Value = serde_json::from_str(raw).expect("fixture 不是合法 JSON");
        let cases = doc["cases"].as_array().expect("fixture 缺 cases");
        assert!(!cases.is_empty(), "fixture 不能是空的");

        for c in cases {
            let sql = c["sql"].as_str().expect("case 缺 sql");
            let want_kind = c["kind"].as_str();
            let got = guard_statement(sql);
            match (want_kind, got.as_ref()) {
                (None, None) => {}
                (None, Some(h)) => panic!("{sql:?} 不该命中，实际命中 {}", h.kind.as_str()),
                (Some(want), None) => panic!("{sql:?} 应命中 {want}，实际未命中"),
                (Some(want), Some(h)) => {
                    assert_eq!(h.kind.as_str(), want, "{sql:?} 的 kind 不一致");
                    if let Some(table) = c["table"].as_str() {
                        assert_eq!(h.table, table, "{sql:?} 的 table 不一致");
                    }
                    if let Some(advisory) = c["advisory"].as_bool() {
                        assert_eq!(h.advisory, advisory, "{sql:?} 的 advisory 不一致");
                    }
                }
            }
        }
    }
}
