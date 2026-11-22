//! 冷启动基线：进程启动 → 前端首帧。
//!
//! 为什么起点必须在 Rust 的 `main()`：`performance.now()` 的 0 点是 document start，
//! 不含进程创建、单实例插件探测与 WebView2 初始化——而那正是冷启动的大头。
//! 只有把起点放在进程第一行，报出来的数字才是用户体感的那一段。
//!
//! 只记日志、不加任何等待：这条打点在首帧之后执行，不在启动路径上。

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

static PROCESS_START: OnceLock<Instant> = OnceLock::new();

/// 首帧总耗时。诊断包要带走这个数，不能只让它躺在日志里。
///
/// 🔴 **不能用 0 当「还没到首帧」的哨兵**：机器够快时首帧就是 0 ms，
/// 那样合法的 0 会被读成「没记录」，诊断包里凭空少一项。用独立布尔位表达「有没有」。
static FIRST_FRAME_MS: AtomicU64 = AtomicU64::new(0);
static FIRST_FRAME_SET: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// 各段耗时。只存白名单内的段名，重复调用同一段时**保留第一次**——
/// 同一个段被触发两次说明调用方有问题，取首次才能反映真实启动路径。
static STAGES_MS: Mutex<Vec<(&'static str, u64)>> = Mutex::new(Vec::new());

/// `main()` 第一件事调这个。重复调用无副作用（只认第一次）。
pub fn mark_process_start() {
    let _ = PROCESS_START.set(Instant::now());
}

/// 首帧判定的三种结果。
///
/// 抽成纯函数不是为了好看：进程级 `OnceLock` 一旦被 `mark_process_start` 设置就回不去，
/// 在共享的测试进程里**造不出「未标记起点」状态**（同级测试并行执行，谁先跑谁就把
/// 静态设了）。旧测试 `if PROCESS_START.get().is_none()` 就是这种 TOCTOU 竞态——
/// 检查时还是 None、断言时已被别的用例设上，于是偶发红。判定逻辑挪到纯函数里，
/// 三个分支才都能被确定性地钉住。
#[derive(Debug, PartialEq, Eq)]
enum FirstFrameOutcome {
    /// 起点没记过（只可能出现在测试/嵌入式场景）：不编造数字。
    NoStart,
    /// 已经算过：原样回放，不重新 `elapsed()`。
    Reuse(u64),
    /// 首次报到：用起点算总耗时。
    Measure,
}

fn decide_first_frame(start: Option<Instant>, recorded: Option<u64>) -> FirstFrameOutcome {
    match (start, recorded) {
        (None, _) => FirstFrameOutcome::NoStart,
        (Some(_), Some(ms)) => FirstFrameOutcome::Reuse(ms),
        (Some(_), None) => FirstFrameOutcome::Measure,
    }
}

/// 前端报到首帧。返回进程启动到此刻的毫秒数；起点没记过（测试环境）时返回 `None`。
///
/// 🔴 **重复调用必须返回第一次的值**：整页刷新（改代码后 HMR 兜底 reload、手动 F5）
/// 会让前端模块重新求值、再报一次首帧，而进程起点是进程级静态。旧实现在这里重新
/// `elapsed()`，于是「刷新间隔」被当成启动耗时写进日志与历史——`boot-history.jsonl`
/// 里那些 1041312 ms / 525948 ms 就是这么来的，直接把中位数算歪。
pub fn first_frame(frontend_ms: f64) -> Option<u64> {
    let recorded = if FIRST_FRAME_SET.load(Ordering::SeqCst) {
        Some(FIRST_FRAME_MS.load(Ordering::SeqCst))
    } else {
        None
    };
    match decide_first_frame(PROCESS_START.get().copied(), recorded) {
        FirstFrameOutcome::NoStart => None,
        FirstFrameOutcome::Reuse(ms) => Some(ms),
        FirstFrameOutcome::Measure => {
            let start = PROCESS_START.get()?;
            // 并发兜底：两个前端同时报到时只让一个算 elapsed，另一个读缓存。
            if FIRST_FRAME_SET
                .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
                .is_err()
            {
                return Some(FIRST_FRAME_MS.load(Ordering::SeqCst));
            }
            let total = start.elapsed().as_millis() as u64;
            FIRST_FRAME_MS.store(total, Ordering::SeqCst);
            log::info!(
                "冷启动：进程启动 → 前端首帧 {total} ms（其中前端自报 {frontend_ms:.0} ms）"
            );
            Some(total)
        }
    }
}

/// 启动分段：目录树 / 索引就绪 / 首批诊断。
///
/// 「首屏可编辑」那一段不在这里——它由 [`first_frame`] 记（同一个时刻），
/// 白名单里再放一个 `editable` 只会让同一时刻出现两条日志，读的人要去比对哪个才算。
/// 白名单固定三个名字：前端传错既不报错也不记，避免日志里冒出拼错的阶段名。
pub const STAGES: [&str; 3] = ["tree", "index", "diag"];

/// 记一段。返回进程启动到该段的毫秒数；起点没记过或段名不在白名单时返回 `None`。
pub fn stage(name: &str, frontend_ms: f64) -> Option<u64> {
    let start = PROCESS_START.get()?;
    // 从白名单里取出 `&'static str`：这样快照里存的是编译期字面量，不会有生命周期问题。
    let known = STAGES.iter().find(|s| **s == name).copied()?;
    let total = start.elapsed().as_millis() as u64;
    if let Ok(mut slots) = STAGES_MS.lock() {
        record_stage(&mut slots, known, total);
    }
    log::info!("启动分段：进程启动 → {name} {total} ms（其中前端自报 {frontend_ms:.0} ms）");
    Some(total)
}

/// 记一段耗时。同一段第二次出现时**保留第一次**（取首次才反映真实启动路径）。
/// 返回是否真的写进去了，便于单测。
pub fn record_stage(slots: &mut Vec<(&'static str, u64)>, name: &'static str, ms: u64) -> bool {
    if slots.iter().any(|(n, _)| *n == name) {
        return false;
    }
    slots.push((name, ms));
    true
}

/// 启动耗时快照，供诊断包带走。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Snapshot {
    /// 进程启动 → 前端首帧。没到首帧时为 `None`（不是 0：0 会被读成「秒开」）。
    pub first_frame_ms: Option<u64>,
    pub stages: Vec<(&'static str, u64)>,
}

pub fn snapshot() -> Snapshot {
    Snapshot {
        first_frame_ms: if FIRST_FRAME_SET.load(Ordering::SeqCst) {
            Some(FIRST_FRAME_MS.load(Ordering::SeqCst))
        } else {
            None
        },
        stages: STAGES_MS.lock().map(|v| v.clone()).unwrap_or_default(),
    }
}

/// 启动历史文件（每行一条记录）。
pub fn history_path(config_dir: &std::path::Path) -> std::path::PathBuf {
    config_dir.join("boot-history.jsonl")
}

/// 保留的天数上限：40 条足够做中位数，也不会让文件长成没人看的样子。
const HISTORY_SLOTS: usize = 40;

/// 启动形态标签：`dev` = `tauri dev`（前端来自 vite dev server）；
/// `app` = 内嵌 dist（`tauri build`，含安装后运行）。
///
/// 🔴 **为什么必须分开记**：两者的首帧不是一回事。dev 的首帧要多等一次 vite 的
/// HTML transform（实测 8.2s，preheat 之后才降到 0.1s），安装版直接读内嵌资源
/// （实测 1.7~2.2s）。混在一起算中位数，基线就会随「最近跑没跑 dev」在 2s 与 9s
/// 之间跳——门禁要么永远不红，要么天天红，两种都比没有门禁更糟。
///
/// 抽成纯函数是为了能被单测钉住：`tauri::is_dev()` 在 `cargo test` 下的取值属于
/// 实现细节，直接断言它会把测试绑死在 tauri 的构建行为上。
pub fn mode_label(is_dev: bool) -> &'static str {
    if is_dev {
        "dev"
    } else {
        "app"
    }
}

/// 把本次启动写进历史。**只在首帧之后调用一次**，不在启动路径上。
///
/// 🔴 为什么必须落盘：`log::info!` 在 release 构建里根本没有控制台（`windows_subsystem`），
/// 启动耗时只存在于开发机的终端里。没有历史文件，「启动变慢了」就永远只能靠感觉。
/// 写盘失败一律吞掉——启动打点不该让应用开不起来。
pub fn append_history(config_dir: &std::path::Path) {
    let snap = snapshot();
    let Some(first) = snap.first_frame_ms else {
        return;
    };
    let stages: serde_json::Map<String, serde_json::Value> = snap
        .stages
        .iter()
        .map(|(k, v)| ((*k).to_string(), serde_json::json!(v)))
        .collect();
    let line = serde_json::json!({
        "ts": crate::crash::now_ms(),
        "firstFrameMs": first,
        "mode": mode_label(tauri::is_dev()),
        "stages": stages,
    })
    .to_string();

    let path = history_path(config_dir);
    let mut lines: Vec<String> = std::fs::read_to_string(&path)
        .unwrap_or_default()
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| l.to_string())
        .collect();
    lines.push(line);
    if lines.len() > HISTORY_SLOTS {
        lines.drain(0..lines.len() - HISTORY_SLOTS);
    }
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(&path, format!("{}\n", lines.join("\n")));
}

/// 本进程只落一条历史。
///
/// 🔴 为什么不是直接调 `append_history`：整页刷新会让 `boot_report` 再来一次，
/// 而窗口只有 [`HISTORY_SLOTS`] 条——反复刷新两三次就能把真实分布挤出去，
/// 剩下全是一个值。守卫放在这里而不是 [append_history] 内部，是为了让那个函数
/// 保持「按给定快照写一条」的纯语义，滚动淘汰逻辑还能被单测直接覆盖。
pub fn append_history_once(config_dir: &std::path::Path) {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| append_history(config_dir));
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 没走 `main()` 的进程（单元测试）不能假装有基线：返回 None，别报一个假的 0。
    ///
    /// 走纯函数而不是 `first_frame`：同进程里别的用例会把 `PROCESS_START` 设上，
    /// 「未标记起点」这个前提在共享测试进程里**根本重建不出来**。旧写法
    /// （先 `if PROCESS_START.get().is_none()` 再断言）是 TOCTOU 竞态，同一文件里
    /// 另一条测试的注释其实早就承认了这点，两者互相矛盾。
    #[test]
    fn 没有进程起点时不编造首帧() {
        assert_eq!(decide_first_frame(None, None), FirstFrameOutcome::NoStart);
        assert_eq!(
            decide_first_frame(None, Some(9)),
            FirstFrameOutcome::NoStart,
            "起点缺失时连缓存都不该回放——那说明起点和缓存对不上账"
        );
    }

    /// 判定必须区分「首次测量」与「重放缓存」，否则整页刷新会把刷新间隔算成启动耗时。
    #[test]
    fn 首帧判定区分首次与重放() {
        let now = Instant::now();
        assert_eq!(
            decide_first_frame(Some(now), Some(1234)),
            FirstFrameOutcome::Reuse(1234)
        );
        assert_eq!(
            decide_first_frame(Some(now), None),
            FirstFrameOutcome::Measure
        );
    }

    /// 标了起点之后必须给出一个非零且**幂等**的量级。
    ///
    /// 🔴 旧断言是 `b >= a`，那在「第二次重新算 elapsed」的实现下也成立——正是它
    /// 放过了 `boot-history.jsonl` 里 1041312 ms 那类脏数据。整页刷新会再报一次
    /// 首帧，第二次必须是**同一个数**，否则「刷新间隔」被记成启动耗时。
    #[test]
    fn 标记之后给出总耗时且重复调用不变() {
        mark_process_start();
        let a = first_frame(12.0).expect("标记后应有基线");
        std::thread::sleep(std::time::Duration::from_millis(2));
        let b = first_frame(12.0).expect("标记后应有基线");
        assert_eq!(a, b, "重复报首帧应原样返回首次值：{a} → {b}");
    }

    /// 段名拼错了要静默丢掉：宁可少一行日志，也不要日志里出现拼错的阶段名。
    #[test]
    fn 未知段名不记() {
        mark_process_start();
        assert_eq!(stage("editble", 1.0), None);
        assert_eq!(stage("", 1.0), None);
        // 「首屏」由 first_frame 记，不在分段白名单里——重复记同一时刻会让日志对不上账
        assert_eq!(stage("editable", 1.0), None);
        assert!(stage("index", 1.0).is_some());
    }

    /// 同一段被触发两次时保留首次：第二次多半是重试/重复渲染，记它会让启动看着变慢。
    #[test]
    fn 分段重复出现只保留第一次() {
        let mut slots: Vec<(&'static str, u64)> = Vec::new();
        assert!(record_stage(&mut slots, "tree", 120));
        assert!(!record_stage(&mut slots, "tree", 900), "第二次不该覆盖");
        assert_eq!(slots, vec![("tree", 120)]);
        assert!(record_stage(&mut slots, "index", 500));
        assert_eq!(slots.len(), 2);
    }

    /// 快照给诊断包用：报过首帧后必须有值。
    ///
    /// 🔴 不能断言「一开始是 None」：`FIRST_FRAME_SET` 是进程级静态，
    /// 同进程里别的用例可能已经报过首帧，那条断言会随执行顺序 flaky。
    /// 也**不能断言值 > 0**：机器够快时首帧就是 0 ms，那是合法值（这正是把
    /// 「有没有」与「是多少」拆成两个原子的原因）。
    #[test]
    fn 快照能取到首帧耗时() {
        mark_process_start();
        let _ = first_frame(1.0);
        assert!(snapshot().first_frame_ms.is_some(), "报过首帧就应有值");
    }

    /// 启动历史只保留最近 N 条：文件是给「看趋势」用的，不是审计日志。
    #[test]
    fn 启动历史滚动保留有限条数() {
        let dir = crate::test_support::tmp("boot-history");
        mark_process_start();
        let _ = first_frame(1.0);
        for _ in 0..(HISTORY_SLOTS + 5) {
            append_history(&dir);
        }
        let text = std::fs::read_to_string(history_path(&dir)).unwrap();
        let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
        assert_eq!(lines.len(), HISTORY_SLOTS, "实测 {}", lines.len());
        // 每行都必须是合法 JSON，否则脚本解析会在半路炸
        for line in &lines {
            let v: serde_json::Value = serde_json::from_str(line).expect("必须是合法 JSON");
            assert!(v["firstFrameMs"].is_u64() || v["firstFrameMs"].is_i64());
            // 形态字段是 check-boot-budget 分组比较的依据：少了它，dev 与安装版
            // 的首帧会被算进同一个中位数（实测差 4 倍）。
            assert!(v["mode"].is_string(), "缺少 mode 字段：{line}");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// 两种形态必须给出不同的标签，否则分组等于没做。
    #[test]
    fn 启动形态标签区分_dev_与_app() {
        assert_eq!(mode_label(true), "dev");
        assert_eq!(mode_label(false), "app");
        assert_ne!(mode_label(true), mode_label(false));
    }
}
