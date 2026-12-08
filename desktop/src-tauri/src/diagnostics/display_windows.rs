//! Read-only Windows settings for this process/session, without client names or session identifiers.
use serde_json::{json, Value};
use windows::core::{w, PCWSTR, PWSTR};
use windows::Win32::Foundation::{ERROR_SUCCESS, HANDLE};
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::System::Registry::{
    RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD, RRF_RT_REG_SZ,
};
use windows::Win32::System::RemoteDesktop::{
    WTSClientProtocolType, WTSFreeMemory, WTSQuerySessionInformationW, WTS_CURRENT_SERVER_HANDLE,
    WTS_CURRENT_SESSION,
};
use windows::Win32::UI::HiDpi::GetProcessDpiAwareness;
use windows::Win32::UI::WindowsAndMessaging::{
    GetSystemMetrics, SystemParametersInfoW, SM_REMOTESESSION, SPI_GETFONTSMOOTHING,
    SPI_GETFONTSMOOTHINGCONTRAST, SPI_GETFONTSMOOTHINGORIENTATION, SPI_GETFONTSMOOTHINGTYPE,
    SYSTEM_PARAMETERS_INFO_ACTION, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
};

const VERSION_KEY: PCWSTR = w!(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion");

pub(super) fn runtime_version(webview: &tauri::webview::PlatformWebview) -> Option<String> {
    let mut value = Default::default();
    let result = unsafe { webview.environment().BrowserVersionString(&mut value) };
    let version = if result.is_ok() {
        unsafe { value.to_string() }.ok()
    } else {
        None
    };
    // WebView2 allocates this string with COM's allocator, not Rust's allocator.
    if !value.is_null() {
        unsafe { CoTaskMemFree(Some(value.0.cast())) };
    }
    version
}

fn version_string(name: PCWSTR) -> Option<String> {
    let mut buffer = [0u16; 256];
    let mut bytes = std::mem::size_of_val(&buffer) as u32;
    // Fixed, local HKLM value; no registry enumeration, writes or elevation.
    let result = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            VERSION_KEY,
            name,
            RRF_RT_REG_SZ,
            None,
            Some(buffer.as_mut_ptr().cast()),
            Some(&mut bytes),
        )
    };
    if result != ERROR_SUCCESS {
        return None;
    }
    let end = buffer.iter().position(|c| *c == 0).unwrap_or(buffer.len());
    Some(String::from_utf16_lossy(&buffer[..end]))
}

fn version_revision() -> Option<u32> {
    let mut value = 0u32;
    let mut bytes = std::mem::size_of_val(&value) as u32;
    let result = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            VERSION_KEY,
            w!("UBR"),
            RRF_RT_REG_DWORD,
            None,
            Some((&mut value as *mut u32).cast()),
            Some(&mut bytes),
        )
    };
    (result == ERROR_SUCCESS).then_some(value)
}

fn parameter(action: SYSTEM_PARAMETERS_INFO_ACTION) -> Option<u32> {
    let mut value = 0u32;
    // These SPI_GET actions return a BOOL/DWORD in a 32-bit buffer, including on 64-bit Windows.
    unsafe {
        SystemParametersInfoW(
            action,
            0,
            Some((&mut value as *mut u32).cast()),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
    }
    .ok()
    .map(|_| value)
}

fn session_protocol() -> Option<u16> {
    let mut buffer = PWSTR::null();
    let mut bytes = 0u32;
    let result = unsafe {
        WTSQuerySessionInformationW(
            WTS_CURRENT_SERVER_HANDLE,
            WTS_CURRENT_SESSION,
            WTSClientProtocolType,
            &mut buffer,
            &mut bytes,
        )
    };
    let protocol = if result.is_ok() && !buffer.is_null() && bytes >= 2 {
        Some(unsafe { buffer.0.cast::<u16>().read_unaligned() })
    } else {
        None
    };
    if !buffer.is_null() {
        unsafe { WTSFreeMemory(buffer.0.cast()) };
    }
    protocol
}

/// 启动路径用的极轻探测：只读两项系统设置，不碰注册表也不查 WTS。
///
/// 🔴 WebView2（Chromium）在 Windows 上**硬跟随** `SPI_GETFONTSMOOTHING`：关掉时
/// DirectWrite 只能走灰度抗锯齿，且没有命令行开关能绕过（`--disable-lcd-text` 只会
/// 更差）。而 JetBrains Runtime 自己决定 AA 模式，所以同一台机器上 DataGrip 清晰、
/// 我们发虚。前端据此切字体族补偿，见 `fonts.css` 的 `[data-text-render]` 段。
pub(super) fn text_render_quality() -> Value {
    json!({
        "fontSmoothing": parameter(SPI_GETFONTSMOOTHING).map(|value| value != 0),
        "remoteSession": unsafe { GetSystemMetrics(SM_REMOTESESSION) } != 0,
    })
}

pub(super) fn snapshot() -> Value {
    let awareness = unsafe { GetProcessDpiAwareness(HANDLE::default()) }
        .ok()
        .map(|value| value.0);
    json!({
        "platform": "windows",
        "windows": {
            "productName": version_string(w!("ProductName")),
            "displayVersion": version_string(w!("DisplayVersion")),
            "build": version_string(w!("CurrentBuildNumber")), "revision": version_revision(),
            "processDpiAwareness": awareness,
            "remoteSessionMetric": unsafe { GetSystemMetrics(SM_REMOTESESSION) } != 0,
            "sessionProtocol": session_protocol(),
            "fontSmoothing": {
                "enabled": parameter(SPI_GETFONTSMOOTHING).map(|value| value != 0),
                "type": parameter(SPI_GETFONTSMOOTHINGTYPE),
                "contrast": parameter(SPI_GETFONTSMOOTHINGCONTRAST),
                "orientation": parameter(SPI_GETFONTSMOOTHINGORIENTATION),
            },
        },
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn windows_display_settings_can_be_read_without_interactive_ui() {
        let value = super::snapshot();
        assert_eq!(value["platform"], "windows");
        assert!(value["windows"]["remoteSessionMetric"].is_boolean());
        let smoothing = &value["windows"]["fontSmoothing"]["enabled"];
        assert!(smoothing.is_boolean() || smoothing.is_null());
        assert!(value.to_string().len() < 2048);
    }
}
