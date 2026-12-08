//! Display evidence is deliberately separate from state: it can be previewed and excluded.

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::Read;

fn text(value: &Value, max: usize) -> Value {
    value
        .as_str()
        .map(|s| {
            s.chars()
                .filter(|c| !c.is_control())
                .take(max)
                .collect::<String>()
        })
        .into()
}

fn number(value: &Value, max: f64) -> Value {
    value
        .as_f64()
        .filter(|n| n.is_finite() && *n >= 0.0 && *n <= max)
        .into()
}

fn choice(value: &Value, choices: &[&str]) -> Value {
    value.as_str().filter(|s| choices.contains(s)).into()
}

fn list(value: &Value, max: usize, map: impl Fn(&Value) -> Value) -> Vec<Value> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .take(max)
        .map(map)
        .collect()
}

fn faces(value: &Value) -> Value {
    json!({
        "truncated": value["truncated"].as_bool(),
        "faces": list(&value["faces"], 128, |face| json!({
            "family": choice(&face["family"], &["Noto Sans SC", "JetBrains Mono"]),
            "status": choice(&face["status"], &["unloaded", "loading", "loaded", "error"]),
            "weight": text(&face["weight"], 24),
            "style": text(&face["style"], 24),
        })),
    })
}

fn font_snapshot(fonts: &Value) -> Value {
    json!({
        "apiSupported": fonts["apiSupported"].as_bool(),
        "initialStatus": choice(&fonts["initialStatus"], &["loading", "loaded"]),
        "finalStatus": choice(&fonts["finalStatus"], &["loading", "loaded"]),
        "initialFaces": faces(&fonts["initialFaces"]), "finalFaces": faces(&fonts["finalFaces"]),
        "probe": {
            "status": choice(&fonts["probe"]["status"], &["complete", "timeout", "unsupported"]),
            "probes": list(&fonts["probe"]["probes"], 2, |p| json!({
                "family": choice(&p["family"], &["Noto Sans SC", "JetBrains Mono"]),
                "status": choice(&p["status"], &["loaded", "missing", "error"]),
                "matchedFaces": number(&p["matchedFaces"], 128.0),
            })),
        },
    })
}

fn surface_snapshot(s: &Value) -> Value {
    json!({
        "role": choice(&s["role"], &["interface", "editor", "grid", "gridCell"]),
        "present": s["present"].as_bool(), "requestedFamily": text(&s["requestedFamily"], 256),
        "fontSize": number(&s["fontSize"], 256.0), "fontWeight": text(&s["fontWeight"], 24),
        "fontStyle": text(&s["fontStyle"], 24), "lineHeight": text(&s["lineHeight"], 32),
        "letterSpacing": text(&s["letterSpacing"], 32), "textRendering": text(&s["textRendering"], 32),
        "fontSmoothing": text(&s["fontSmoothing"], 32), "transform": text(&s["transform"], 160),
        "cssZoom": text(&s["cssZoom"], 32), "opacity": number(&s["opacity"], 1.0),
        "latinWidth": number(&s["latinWidth"], 16384.0), "chineseWidth": number(&s["chineseWidth"], 16384.0),
    })
}

/// 界面/代码字体族只可能在这两套之间切换（系统关掉字体平滑时切雅黑，见前端
/// `lib/textRender.ts`）。用枚举白名单而不是截断字符串：这是前端传来的 JSON，
/// 白名单之外一律丢弃，符合「不信任前端对象」的脱敏原则。
const UI_FAMILIES: [&str; 2] = [
    "\"Noto Sans SC\", \"Segoe UI\", \"Microsoft YaHei UI\", sans-serif",
    "\"Microsoft YaHei UI\", \"Microsoft YaHei\", \"Segoe UI\", sans-serif",
];
const CODE_FAMILIES: [&str; 2] = [
    "\"JetBrains Mono\", \"Noto Sans SC\", Consolas, monospace",
    "\"JetBrains Mono\", \"Microsoft YaHei UI\", Consolas, monospace",
];

fn reference_snapshot(value: &Value) -> Value {
    let families = &value["families"];
    json!({
        "version": number(&value["version"], 1024.0),
        // 同版本号不代表同字体：两台机器对比度量前必须先看这里。
        "families": {
            "interface": choice(&families["interface"], &UI_FAMILIES[..]),
            "code": choice(&families["code"], &CODE_FAMILIES[..]),
        },
        "metrics": list(&value["metrics"], 6, |metric| json!({
            "role": choice(&metric["role"], &["interface", "code"]),
            "weight": number(&metric["weight"], 1000.0),
            "fontSize": number(&metric["fontSize"], 256.0),
            "latinWidth": number(&metric["latinWidth"], 16384.0),
            "chineseWidth": number(&metric["chineseWidth"], 16384.0),
        })),
    })
}

/// Reconstruct every nested field; accepting an arbitrary frontend JSON object would bypass state redaction.
pub fn sanitize_browser(raw: &Value) -> Value {
    let viewport = &raw["viewport"];
    let screen = &raw["screen"];
    let entry = raw["build"]["entryAsset"].as_str().filter(|s| {
        s.starts_with("index-")
            && s.ends_with(".js")
            && s.len() <= 128
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
    });
    json!({
        "captureStatus": choice(&raw["captureStatus"], &["ok", "unavailable"]),
        "devicePixelRatio": number(&raw["devicePixelRatio"], 16.0),
        "viewport": {
            "width": number(&viewport["width"], 65536.0), "height": number(&viewport["height"], 65536.0),
            "scale": number(&viewport["scale"], 32.0),
            "visualWidth": number(&viewport["visualWidth"], 65536.0),
            "visualHeight": number(&viewport["visualHeight"], 65536.0),
        },
        "screen": {
            "width": number(&screen["width"], 65536.0), "height": number(&screen["height"], 65536.0),
            "colorDepth": number(&screen["colorDepth"], 128.0), "pixelDepth": number(&screen["pixelDepth"], 128.0),
        },
        "build": { "mode": choice(&raw["build"]["mode"], &["production", "development", "test"]), "entryAsset": entry },
        "defaults": {
            "uiFamily": text(&raw["defaults"]["uiFamily"], 256),
            "codeFamily": text(&raw["defaults"]["codeFamily"], 256),
            // "grayscale" 表示系统关了字体平滑、已切系统雅黑；缺省 = 默认字体。
            "textRender": choice(&raw["defaults"]["textRender"], &["grayscale"]),
        },
        "fonts": font_snapshot(&raw["fonts"]),
        "surfaces": list(&raw["surfaces"], 4, surface_snapshot),
        "referenceBeforeProbe": reference_snapshot(&raw["referenceBeforeProbe"]),
        "referenceAfterProbe": reference_snapshot(&raw["referenceAfterProbe"]),
    })
}

fn hash_reader(mut reader: impl Read) -> std::io::Result<String> {
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = reader.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hash.finalize()))
}

pub fn collect(browser: Option<&Value>, window: Option<&Value>) -> String {
    // Version labels can be reused; hash the actual running binary without disclosing its path.
    // collect runs inside export_diagnostics' spawn_blocking, never on the startup/UI thread.
    let binary_hash = std::env::current_exe()
        .ok()
        .and_then(|path| std::fs::File::open(path).ok())
        .and_then(|file| hash_reader(file).ok());
    json!({
        "schemaVersion": 1,
        "build": { "appVersion": env!("CARGO_PKG_VERSION"), "debug": cfg!(debug_assertions), "binarySha256": binary_hash },
        "availableWebviewRuntimeVersion": tauri::webview_version().ok(),
        "window": window,
        "browser": browser.map(sanitize_browser),
        "system": system(),
    }).to_string()
}

/// Query the existing main WebView: an installed runtime may have updated since it was started.
pub async fn window_snapshot(app: &tauri::AppHandle) -> Value {
    use tauri::Manager;
    let Some(window) = app.get_webview_window("main") else {
        return Value::Null;
    };
    let scale = window.scale_factor().ok();
    let size = window.inner_size().ok();
    #[cfg(windows)]
    let version = {
        let (send, receive) = tokio::sync::oneshot::channel();
        if window
            .with_webview(move |webview| {
                let _ = send.send(windows::runtime_version(&webview));
            })
            .is_ok()
        {
            tokio::time::timeout(std::time::Duration::from_millis(800), receive)
                .await
                .ok()
                .and_then(Result::ok)
                .flatten()
        } else {
            None
        }
    };
    #[cfg(not(windows))]
    let version: Option<String> = None;
    json!({ "scaleFactor": scale, "physicalWidth": size.map(|s| s.width),
        "physicalHeight": size.map(|s| s.height), "activeWebviewRuntimeVersion": version })
}

#[cfg(windows)]
#[path = "display_windows.rs"]
mod windows;

#[cfg(windows)]
fn system() -> Value {
    windows::snapshot()
}

/// 启动时探测文字渲染能力：`fontSmoothing: false` 表示 WebView2 只能走灰度抗锯齿。
///
/// 只读两个系统值（微秒级），不进注册表，可以放启动路径。
/// 非 Windows 返回 `null`（未知 ≠ 关闭），前端保持默认字体。
pub fn text_render_quality() -> Value {
    #[cfg(windows)]
    {
        windows::text_render_quality()
    }
    #[cfg(not(windows))]
    {
        json!({ "fontSmoothing": Value::Null, "remoteSession": Value::Null })
    }
}

// Unavailable Windows settings are unknown, not evidence that font smoothing or RDP is disabled.
#[cfg(not(windows))]
fn system() -> Value {
    json!({ "platform": std::env::consts::OS, "windows": null })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn display_snapshot_drops_unknown_fields_and_bounds_values() {
        let raw = json!({
            "captureStatus": "ok", "password": "secret", "devicePixelRatio": -2,
            "viewport": { "width": 1920, "height": 1e9, "sql": "SELECT secret" },
            "build": { "entryAsset": "https://private/index.js" },
            "surfaces": [{ "role": "editor", "requestedFamily": "x".repeat(500), "text": "SELECT secret" }],
            "fonts": { "probe": { "status": "complete", "probes": [{ "family": "JetBrains Mono", "status": "loaded", "matchedFaces": 1 }] } },
        });
        let clean = sanitize_browser(&raw);
        assert!(!clean.to_string().contains("secret"));
        assert!(clean["devicePixelRatio"].is_null());
        assert_eq!(clean["viewport"]["width"], 1920.0);
        assert!(clean["viewport"]["height"].is_null());
        assert!(clean["build"]["entryAsset"].is_null());
        assert_eq!(
            clean["surfaces"][0]["requestedFamily"]
                .as_str()
                .unwrap()
                .len(),
            256
        );
        assert_eq!(clean["fonts"]["probe"]["probes"][0]["status"], "loaded");
    }

    #[test]
    fn unavailable_and_oversized_font_data_remain_bounded() {
        let raw = json!({
            "fonts": { "initialFaces": { "faces": vec![json!({ "family": "Noto Sans SC", "status": "error" }); 200] } },
            "surfaces": vec![json!({ "role": "grid" }); 20],
        });
        let clean = sanitize_browser(&raw);
        assert_eq!(
            clean["fonts"]["initialFaces"]["faces"]
                .as_array()
                .unwrap()
                .len(),
            128
        );
        assert_eq!(clean["surfaces"].as_array().unwrap().len(), 4);
        assert!(sanitize_browser(&Value::Null)["devicePixelRatio"].is_null());
    }

    #[test]
    fn binary_hash_identifies_content_without_a_path() {
        assert_eq!(
            hash_reader(&b"abc"[..]).unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            hash_reader(&b"abc"[..]).unwrap(),
            hash_reader(&b"abc"[..]).unwrap()
        );
        assert_ne!(
            hash_reader(&b"abc"[..]).unwrap(),
            hash_reader(&b"abd"[..]).unwrap()
        );
    }

    #[test]
    fn fixed_reference_is_allowlisted_bounded_and_optional() {
        let raw = json!({ "referenceAfterProbe": { "version": 1, "secret": "private text",
            "metrics": vec![json!({ "role": "code", "weight": 600, "fontSize": 13,
                "latinWidth": 220.5, "chineseWidth": -1, "text": "private text" }); 100] } });
        let clean = sanitize_browser(&raw);
        let reference = &clean["referenceAfterProbe"];
        assert_eq!(reference["version"], 1.0);
        assert_eq!(reference["metrics"].as_array().unwrap().len(), 6);
        assert_eq!(reference["metrics"][0]["latinWidth"], 220.5);
        assert!(reference["metrics"][0]["chineseWidth"].is_null());
        assert!(!clean.to_string().contains("private text"));
        assert!(clean["referenceBeforeProbe"]["version"].is_null());
    }

    #[test]
    fn reference_font_families_are_allowlisted() {
        // 字体族随渲染能力在两套之间切换，但仍然是**枚举**：白名单之外的字符串
        // 一律丢弃，不能把任意前端内容带进诊断包。
        let raw = json!({ "referenceAfterProbe": { "version": 1, "metrics": [],
            "families": {
                "interface": "\"Microsoft YaHei UI\", \"Microsoft YaHei\", \"Segoe UI\", sans-serif",
                "code": "Comic Sans MS",
            } } });
        let clean = sanitize_browser(&raw);
        let families = &clean["referenceAfterProbe"]["families"];
        assert_eq!(
            families["interface"],
            "\"Microsoft YaHei UI\", \"Microsoft YaHei\", \"Segoe UI\", sans-serif"
        );
        assert!(families["code"].is_null());
    }
}
