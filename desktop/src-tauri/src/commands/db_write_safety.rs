use crate::commands::db_cmds::code_label;
use crate::db_engine::connection_lost;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WriteOutcome {
    Rejected,
    Unknown,
}

pub(crate) fn error_parts(error: &str) -> (&str, &str) {
    error.split_once('|').unwrap_or(("unknown", error))
}

fn oracle_error_code(text: &str) -> Option<u32> {
    let text = text.to_ascii_lowercase();
    let at = text
        .find("ora-")
        .map(|i| i + 4)
        .or_else(|| text.find("ora ").map(|i| i + 4))?;
    let digits: String = text[at..]
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    (digits.len() == 5).then(|| digits.parse().ok()).flatten()
}

fn sql_state(text: &str) -> Option<&str> {
    let (_, tail) = text.split_once("sqlstate")?;
    let tail = tail.trim_start_matches(|c: char| !c.is_ascii_alphanumeric());
    let bytes = tail.as_bytes();
    (bytes.len() >= 5 && bytes[..5].iter().all(u8::is_ascii_alphanumeric)).then(|| &tail[..5])
}

pub(crate) fn write_outcome(error: &str) -> WriteOutcome {
    let (code, message) = error_parts(error);
    if code != "sql" || connection_lost(message) {
        return WriteOutcome::Unknown;
    }
    let text = message.to_ascii_lowercase();
    if let Some(state) = sql_state(&text) {
        return if matches!(state.get(..2), Some("21" | "22" | "23" | "42")) {
            WriteOutcome::Rejected
        } else {
            WriteOutcome::Unknown
        };
    }
    if let Some(code) = oracle_error_code(&text) {
        return if matches!(
            code,
            28 | 1012
                | 1013
                | 2396
                | 3113
                | 3114
                | 12154
                | 12203
                | 12500
                | 12520
                | 12535
                | 12537
                | 12543
                | 12545
                | 12560
                | 12571
                | 17008
                | 17410
                | 27146
                | 31350
        ) {
            WriteOutcome::Unknown
        } else {
            WriteOutcome::Rejected
        };
    }
    if [
        "jdbcsqlintegrityconstraintviolationexception",
        "jdbcsqlsyntaxexception",
        "jdbc sqlintegrityconstraintviolationexception",
        "jdbc sqlsyntaxexception",
        "sqlintegrityconstraintviolationexception",
        "sqlsyntaxexception",
        "dataexception",
    ]
    .iter()
    .any(|marker| text.contains(marker))
    {
        WriteOutcome::Rejected
    } else {
        WriteOutcome::Unknown
    }
}

pub(crate) fn contextual_error(context: &str, error: &str) -> String {
    let (code, message) = error_parts(error);
    code_label(code, &format!("{context}：{message}"))
}

pub(crate) fn uncertain_write(context: &str, error: &str) -> String {
    code_label(
        "session-desync",
        &format!(
            "{context}结果未确认，已停止且没有重放；请到目标库核对本批数据。原始错误：{}",
            error_parts(error).1
        ),
    )
}

pub(crate) fn uncertain_commit(error: &str) -> String {
    code_label(
        "commit-unconfirmed",
        &format!(
            "提交结果未确认，本批数据可能已经落库；请到目标库核对后再决定是否重试。原始错误：{}",
            error_parts(error).1
        ),
    )
}

pub(crate) fn is_uncertain_commit(error: &str) -> bool {
    error_parts(error).0 == "commit-unconfirmed"
}

pub(crate) fn public_uncertain_commit(error: &str) -> String {
    code_label("session-desync", error_parts(error).1)
}

pub(crate) fn uncertain_rollback(original: &str, rollback: &str) -> String {
    code_label(
        "session-desync",
        &format!(
            "回滚结果未确认，事务状态未知；请到目标库核对。原始错误：{}；回滚错误：{}",
            error_parts(original).1,
            error_parts(rollback).1
        ),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_definitive_sql_rejection_allows_replay() {
        assert_eq!(
            write_outcome("sql|ORA-00001: unique constraint violated"),
            WriteOutcome::Rejected
        );
        assert_eq!(
            write_outcome("sql|ORA-00942: table or view does not exist"),
            WriteOutcome::Rejected
        );
        for error in [
            "session-desync|响应流错位，写入结果未确认",
            "session-lost|数据库会话已断开",
            "timeout|语句已中断",
            "cancelled|语句已中断",
            "unreachable|网络中断",
            "bridge|桥进程已退出",
            "other|未知驱动错误",
            "sql|java.lang.IllegalStateException: bridge lost after write",
            "sql|Communications link failure",
            "sql|SQLState: 08S01",
            "sql|SQLState: 40001",
            "sql|ORA-03113: end-of-file on communication channel",
            "sql|ORA 1013: user requested cancel",
            "sql|ORA 12154: TNS could not resolve connect identifier",
            "没有错误码的驱动异常",
            "|没有错误分类",
        ] {
            assert_eq!(write_outcome(error), WriteOutcome::Unknown, "{error}");
        }
        for error in [
            "sql|JdbcSQLIntegrityConstraintViolationException: duplicate key",
            "sql|java.sql.SQLSyntaxException: invalid SQL",
            "sql|SQLState: 23505",
            "sql|SQLState: 42000",
        ] {
            assert_eq!(write_outcome(error), WriteOutcome::Rejected, "{error}");
        }
        assert_eq!(
            write_outcome("sql|java.sql.SQLException: SQLState: 08S01; ORA-00001"),
            WriteOutcome::Unknown,
        );
    }

    #[test]
    fn uncertain_messages_never_claim_rollback_or_non_persistence() {
        for error in [
            uncertain_write("批量写入", "timeout|语句已中断"),
            uncertain_commit("session-lost|连接已断开"),
            uncertain_rollback("sql|写入失败", "timeout|回滚超时"),
        ] {
            assert!(
                error.contains("未确认") || error.contains("未知"),
                "{error}"
            );
            assert!(!error.contains("已回滚"), "{error}");
            assert!(!error.contains("未落库"), "{error}");
            assert!(error.contains("核对"), "{error}");
        }
    }

    #[test]
    fn internal_commit_code_is_not_exposed_to_frontend() {
        let internal = uncertain_commit("timeout|提交超时");
        assert!(is_uncertain_commit(&internal));
        let public = public_uncertain_commit(&internal);
        assert!(public.starts_with("session-desync|"));
        assert!(!public.starts_with("commit-unconfirmed|"));
    }
}
