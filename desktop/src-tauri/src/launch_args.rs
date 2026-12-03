//! 「启动工程」与「追加 VM 参数」两个字段的校验。
//!
//! 单独成文件不是因为它们特殊，而是 `launch_config.rs` 的生产段已经贴着 600 行红线
//! （`source-size` 门禁）。校验口径与 `launch_config` 里其它字段同源，所以长度与条目
//! 数上限仍从那里取，不复制常量——两份上限迟早会漂。

use crate::launch_config::{MAX_ENTRIES, MAX_TEXT_CHARS};

/// 启动工程字段的**形状**校验（存在性与白名单在启动时校验，见字段注释）。
pub(crate) fn validate_project_root(root: Option<&str>) -> Result<(), String> {
    let Some(root) = root else { return Ok(()) };
    let path = root.trim();
    if path.is_empty() {
        return Err("启动工程路径不能写成空串（要跟随全局配置就整条留空）".into());
    }
    if path.chars().count() > MAX_TEXT_CHARS {
        return Err("启动工程路径过长".into());
    }
    if path.chars().any(|c| c.is_control()) {
        return Err("启动工程路径含非法字符".into());
    }
    Ok(())
}

/// 追加的 VM 参数：只放行 `-D`。
///
/// 拒绝的三类都不是洁癖：`-X` 与堆配置冲突、`-javaagent` / `-agentlib` 是任意代码执行
/// 与远程调试入口。校验放这里（保存时）而不是启动时过滤，是为了让「写了但不生效」
/// 变成一句明确的错——静默丢弃正是最难查的那类缺陷。
pub fn validate_vm_extra(list: &[String]) -> Result<(), String> {
    if list.len() > MAX_ENTRIES {
        return Err(format!("追加的 VM 参数最多 {MAX_ENTRIES} 条"));
    }
    for raw in list {
        let arg = raw.trim();
        if arg.is_empty() {
            return Err("追加的 VM 参数里不能有空条目".into());
        }
        if arg.chars().count() > MAX_TEXT_CHARS {
            return Err("追加的 VM 参数单条过长".into());
        }
        if arg.chars().any(|c| c.is_control()) {
            return Err("追加的 VM 参数含非法字符".into());
        }
        if arg.starts_with("-X") || arg.starts_with("-agentlib") || arg.starts_with("-javaagent") {
            return Err(format!(
                "「{arg}」不支持：这里只收 -D 参数。堆与元空间请用上面的堆设置，\
                 调试与热替换由本工具管理"
            ));
        }
        if !arg.starts_with("-D") || arg.len() == 2 {
            return Err(format!(
                "「{arg}」不是 -D 参数。这里只收 -D（例如 -Dnc.exclude.modules=testbill）"
            ));
        }
    }
    Ok(())
}
