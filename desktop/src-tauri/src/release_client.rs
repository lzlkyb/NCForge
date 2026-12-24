//! 发版服务连接器（Issue #2）：签名、请求体、返回解析与 HTTP 调用。
//!
//! 服务端不在本仓库——各团队按 `docs/发版服务连接器-协议说明-2026-12-23.md` 在自己的
//! NC 上实现。这里只做客户端，并且对服务端**宽容**：返回里不认识的字段忽略，
//! 可选字段缺失或为 `null` 给默认值，数字和字符串都收。
//!
//! 安全口径：密钥只参与签名；请求体里有补丁的 base64。两者都不进日志、不进错误信息，
//! 错误只带 HTTP 状态、服务地址和服务端自己返回的 `msg`。

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Deserializer, Serialize};
use sha2::Sha256;

use crate::app_error::AppError;

/// 服务路径：拼在环境地址后面。发版请求与重启探活都用它。
pub const SERVICE_PATH: &str = "/service/patchtool";
/// 建连超时：内网服务连不上时 15 秒内给结论（与原 Java 工具一致）。
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// 提交的整体超时：测试环境建单后同步上传部署，服务端等部署完才返回。
pub const SUBMIT_TIMEOUT: Duration = Duration::from_secs(30 * 60);
/// 查询、重启这类即时动作的整体超时。
pub const QUICK_TIMEOUT: Duration = Duration::from_secs(60);
/// 探活：5 秒建连、10 秒整体，超时即算离线。
const PROBE_CONNECT: Duration = Duration::from_secs(5);
const PROBE_TIMEOUT: Duration = Duration::from_secs(10);
/// 错误信息里服务端原文最多保留的字符数（中间件的 HTML 错误页可能很长）。
const DETAIL_CHARS: usize = 300;

/// 一个发版环境的连接参数。`secret` 是解密后的明文，只在内存里存在。
pub struct Endpoint {
    pub url: String,
    pub user: String,
    pub secret: String,
}

/// 环境地址 + 服务路径；地址末尾多写的 `/` 不影响结果。
pub fn service_url(base: &str) -> String {
    format!("{}{SERVICE_PATH}", base.trim().trim_end_matches('/'))
}

/// `hex(HMAC-SHA256(密钥, 用户 + "\n" + 时间戳 + "\n" + 请求体原文))`，与服务端逐字节一致。
///
/// 服务端按**收到的字节**验签，所以签的必须就是发出去的那份 `body`，不能重新序列化一遍。
pub fn sign(secret: &str, user: &str, ts: &str, body: &[u8]) -> String {
    let mut mac =
        Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC 接受任意长度的密钥");
    for part in [user.as_bytes(), b"\n", ts.as_bytes(), b"\n", body] {
        mac.update(part);
    }
    mac.finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// 一行补丁包。`data` 是 zip 原始字节，由命令层读盘后填入。
pub struct ZipRow {
    pub filename: String,
    /// 1 两套系统 / 2 仅主系统 / 3 仅副系统。
    pub scope: u8,
    pub questionid: String,
    pub tester: String,
    pub note: String,
    pub data: Vec<u8>,
}

/// 提交发版的请求体（没有 `action` 字段即为提交）。
pub fn submit_body(memo: &str, restart: bool, rows: &[ZipRow]) -> Vec<u8> {
    let rows: Vec<serde_json::Value> = rows
        .iter()
        .map(|r| {
            serde_json::json!({
                "filename": r.filename,
                "scope": r.scope,
                "questionid": r.questionid,
                "tester": r.tester,
                "vbnote": r.note,
                "data": base64::engine::general_purpose::STANDARD.encode(&r.data),
            })
        })
        .collect();
    serde_json::json!({ "memo": memo, "restart": restart, "rows": rows })
        .to_string()
        .into_bytes()
}

/// 重启测试环境：`target` 为 `all` / `sx`（主系统）/ `hh`（副系统），取值沿用现有服务端。
pub fn restart_body(target: &str) -> Vec<u8> {
    serde_json::json!({ "action": "restart", "target": target })
        .to_string()
        .into_bytes()
}

/// 查当前用户最近 10 张发版单。
pub fn recent_body() -> Vec<u8> {
    br#"{"action":"recent"}"#.to_vec()
}

/// 服务端返回。所有字段可缺、可为 `null`，不认识的字段忽略。
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Reply {
    #[serde(deserialize_with = "text")]
    pub flag: String,
    #[serde(deserialize_with = "text")]
    pub msg: String,
    /// `Y` = 主系统已发出重启命令。
    #[serde(deserialize_with = "text")]
    pub restarting: String,
    /// `Y` = 副系统已发出重启命令，探活地址取 `hh_url`。
    #[serde(deserialize_with = "text")]
    pub hh_restarting: String,
    #[serde(deserialize_with = "text")]
    pub hh_url: String,
    #[serde(deserialize_with = "list")]
    pub bills: Vec<Bill>,
}

/// 一张发版单（「最近发版」只读展示）。
#[derive(Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default)]
pub struct Bill {
    #[serde(deserialize_with = "text")]
    pub vbillcode: String,
    #[serde(deserialize_with = "text")]
    pub time: String,
    #[serde(deserialize_with = "text")]
    pub status: String,
    #[serde(deserialize_with = "text")]
    pub memo: String,
    #[serde(deserialize_with = "list")]
    pub rows: Vec<BillRow>,
}

/// 发版单的一行。`scope` / `state` 是服务端翻好的文字，原样显示。
#[derive(Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default)]
pub struct BillRow {
    #[serde(deserialize_with = "text")]
    pub crowno: String,
    #[serde(deserialize_with = "text")]
    pub files: String,
    #[serde(deserialize_with = "text")]
    pub scope: String,
    #[serde(deserialize_with = "text")]
    pub questionid: String,
    #[serde(deserialize_with = "text")]
    pub tester: String,
    #[serde(deserialize_with = "text")]
    pub state: String,
    #[serde(deserialize_with = "text")]
    pub failreason: String,
}

/// 宽容读文字：`null` → 空串，数字 / 布尔 → 字面值（服务端的行号、状态可能是数字）。
fn text<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    Ok(match serde_json::Value::deserialize(d)? {
        serde_json::Value::Null => String::new(),
        serde_json::Value::String(s) => s,
        other => other.to_string(),
    })
}

/// 宽容读列表：`null` → 空列表。
fn list<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Vec<T>, D::Error> {
    Option::<Vec<T>>::deserialize(d).map(Option::unwrap_or_default)
}

/// 解析一次调用的结果。非 200、不是 JSON、`flag` 不是 `Y` 都是失败，且各有一个稳定的 `code`。
pub fn parse_reply(status: u16, bytes: &[u8]) -> Result<Reply, AppError> {
    if status != 200 {
        return Err(AppError::unavailable(
            "release.http",
            format!("发版服务返回 HTTP {status}：{}", clip(bytes)),
        ));
    }
    let reply: Reply = serde_json::from_slice(bytes).map_err(|_| {
        AppError::data(
            "release.badReply",
            format!("发版服务返回的不是约定的 JSON：{}", clip(bytes)),
        )
    })?;
    if reply.flag != "Y" {
        let msg = if reply.msg.trim().is_empty() {
            "发版服务拒绝了请求，但没有给出原因".to_string()
        } else {
            reply.msg
        };
        return Err(AppError::data("release.rejected", msg));
    }
    Ok(reply)
}

fn clip(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let text = text.trim();
    if text.chars().count() <= DETAIL_CHARS {
        return text.to_string();
    }
    format!("{}…", text.chars().take(DETAIL_CHARS).collect::<String>())
}

/// 重启后要等的一个系统。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WaitTarget {
    pub label: &'static str,
    pub url: String,
}

/// 按返回里的重启标记算出要等哪些系统。副系统没给地址时无法探活，只好不等。
pub fn wait_targets(env_url: &str, reply: &Reply) -> Vec<WaitTarget> {
    let mut targets = Vec::new();
    if reply.restarting == "Y" {
        targets.push(WaitTarget {
            label: "主系统",
            url: service_url(env_url),
        });
    }
    if reply.hh_restarting == "Y" && !reply.hh_url.trim().is_empty() {
        targets.push(WaitTarget {
            label: "副系统",
            url: service_url(&reply.hh_url),
        });
    }
    targets
}

fn now_ms() -> String {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
        .to_string()
}

fn client(connect: Duration, total: Duration) -> Result<reqwest::Client, AppError> {
    reqwest::Client::builder()
        .connect_timeout(connect)
        .timeout(total)
        .build()
        .map_err(|e| AppError::internal("release.client", format!("HTTP 客户端初始化失败：{e}")))
}

fn network_error(url: &str, e: &reqwest::Error) -> AppError {
    let (code, what) = if e.is_timeout() {
        ("release.timeout", "等待发版服务返回超时")
    } else if e.is_connect() {
        ("release.unreachable", "连不上发版服务")
    } else {
        ("release.network", "与发版服务通信失败")
    };
    AppError::unavailable(code, format!("{what}（{}）：{e}", service_url(url)))
}

/// 签名并 POST 一次。`timeout` 按动作选：提交用 [`SUBMIT_TIMEOUT`]，其余用 [`QUICK_TIMEOUT`]。
pub async fn call(ep: &Endpoint, body: Vec<u8>, timeout: Duration) -> Result<Reply, AppError> {
    let ts = now_ms();
    let signature = sign(&ep.secret, &ep.user, &ts, &body);
    let response = client(CONNECT_TIMEOUT, timeout)?
        .post(service_url(&ep.url))
        .header("Content-Type", "application/json;charset=UTF-8")
        .header("X-User", ep.user.as_str())
        .header("X-Ts", ts)
        .header("X-Sign", signature)
        .body(body)
        .send()
        .await
        .map_err(|e| network_error(&ep.url, &e))?;
    let status = response.status().as_u16();
    let bytes = response
        .bytes()
        .await
        .map_err(|e| network_error(&ep.url, &e))?;
    parse_reply(status, &bytes)
}

/// 探活用的客户端：一次等待任务里复用。
pub fn probe_client() -> Result<reqwest::Client, AppError> {
    client(PROBE_CONNECT, PROBE_TIMEOUT)
}

/// GET 服务地址返回 200 即在线；连不上、超时、其它状态都算离线。
pub async fn is_up(client: &reqwest::Client, url: &str) -> bool {
    matches!(client.get(url).send().await, Ok(r) if r.status().as_u16() == 200)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 期望值由 Java `Mac.getInstance("HmacSHA256")`（服务端同款写法）算出，并用 Python hmac 复核。
    /// 密钥 / 用户各带中文，钉住「按 UTF-8 字节签」。
    #[test]
    fn 签名与_java_服务端一致() {
        assert_eq!(
            sign(
                "s3cr3t-密钥",
                "dev01",
                "1797994718099",
                br#"{"action":"recent"}"#
            ),
            "3c1cf1f3a5d9ade5fa907cdcb86bc2a000f7914ad8c0b59854650f9cd8534e57"
        );
        assert_eq!(
            sign("k", "用户", "0", b""),
            "c435049106ad7d6f7d481810c54ad1e792e843aac86763704053d2adb0e5e2db"
        );
    }

    #[test]
    fn 服务地址忽略末尾斜杠与空白() {
        assert_eq!(
            service_url(" http://h:8080// "),
            "http://h:8080/service/patchtool"
        );
    }

    #[test]
    fn 提交请求体带齐字段且内容是_base64() {
        let rows = [ZipRow {
            filename: "7691_改造.zip".into(),
            scope: 2,
            questionid: "7691".into(),
            tester: "李四".into(),
            note: "备注".into(),
            data: b"PK\x03\x04".to_vec(),
        }];
        let body: serde_json::Value =
            serde_json::from_slice(&submit_body("说明", true, &rows)).unwrap();
        assert_eq!(body["memo"], "说明");
        assert_eq!(body["restart"], true);
        assert!(body.get("action").is_none(), "提交不带 action");
        let row = &body["rows"][0];
        assert_eq!(row["filename"], "7691_改造.zip");
        assert_eq!(row["scope"], 2);
        assert_eq!(row["vbnote"], "备注");
        assert_eq!(row["data"], "UEsDBA==");
    }

    #[test]
    fn 重启与查询请求体() {
        let restart: serde_json::Value = serde_json::from_slice(&restart_body("hh")).unwrap();
        assert_eq!(
            restart,
            serde_json::json!({ "action": "restart", "target": "hh" })
        );
        assert_eq!(recent_body(), br#"{"action":"recent"}"#);
    }

    #[test]
    fn 非_200_带状态码且原文被截断() {
        let page = "x".repeat(1000);
        let e = parse_reply(500, page.as_bytes()).unwrap_err();
        assert_eq!(e.code, "release.http");
        assert!(e.detail.contains("HTTP 500"));
        assert!(e.detail.chars().count() < 400, "错误页要截断");
    }

    #[test]
    fn 不是_json_与被拒绝各有编码() {
        assert_eq!(
            parse_reply(200, b"<html>").unwrap_err().code,
            "release.badReply"
        );
        let e =
            parse_reply(200, "{\"flag\":\"N\",\"msg\":\"签名校验失败\"}".as_bytes()).unwrap_err();
        assert_eq!(
            (e.code, e.detail.as_str()),
            ("release.rejected", "签名校验失败")
        );
        let e = parse_reply(200, br#"{"flag":"N"}"#).unwrap_err();
        assert!(e.detail.contains("没有给出原因"));
    }

    #[test]
    fn 返回宽容_未知字段_空值_数字都收() {
        let json = r#"{"flag":"Y","msg":null,"extra":{"a":1},
            "bills":[{"vbillcode":"FB1","rows":[{"crowno":10,"state":"执行成功","newField":true}]},
                     {"vbillcode":"FB2","rows":null}]}"#;
        let reply = parse_reply(200, json.as_bytes()).unwrap();
        assert_eq!(reply.msg, "");
        assert_eq!(reply.bills.len(), 2);
        assert_eq!(reply.bills[0].rows[0].crowno, "10");
        assert_eq!(reply.bills[0].rows[0].failreason, "");
        assert!(reply.bills[1].rows.is_empty());
        let reply = parse_reply(200, br#"{"flag":"Y","bills":null}"#).unwrap();
        assert!(reply.bills.is_empty());
    }

    #[test]
    fn 按重启标记算等待目标() {
        let reply = parse_reply(
            200,
            br#"{"flag":"Y","restarting":"Y","hhRestarting":"Y","hhUrl":"http://b:9090/"}"#,
        )
        .unwrap();
        assert_eq!(
            wait_targets("http://a:8080", &reply),
            vec![
                WaitTarget {
                    label: "主系统",
                    url: "http://a:8080/service/patchtool".into()
                },
                WaitTarget {
                    label: "副系统",
                    url: "http://b:9090/service/patchtool".into()
                },
            ]
        );
        let reply = parse_reply(200, br#"{"flag":"Y","hhRestarting":"Y"}"#).unwrap();
        assert!(
            wait_targets("http://a:8080", &reply).is_empty(),
            "副系统没有地址就不等"
        );
    }
}
