//! 重启等待（Issue #2）：发版服务发出重启命令后，后台每 3 秒探测一次各系统的服务地址，
//! **先探到停止、再探到恢复**才算重启完成——服务端约 3 秒后才结束进程，不先确认停止
//! 会把还没停的旧进程当成「已启动」。进度用 [`EVENT`] 事件推给前端，前端不自己轮询。
//!
//! CLAUDE.md §8.1 六条：
//! 1. **让出点**：每轮 `tokio::time::sleep(ROUND)`；探测是有界 IO（reqwest 10 秒超时）。
//! 2. **生产端异常**：探测出错一律算「离线」，不会让循环提前退出或空转；最坏结果是
//!    「2 分钟没测到停止」或「15 分钟没测到启动」两条终态之一。
//! 3. **结束信号**：每个目标都有显式终态（[`Phase::done`]），全部到终态才退出；
//!    取消与「被新一轮等待替换」走同一个显式分支（`RUN` 代数变了）。
//! 4. **单次成本**：每轮 ≤ 目标数（至多 2）个 GET，频率 1/3 秒，外加一条几百字节的事件。
//! 5. **兜底上限**：总时长 [`GIVE_UP_AFTER`]，到点所有未完成目标判 `timeout`；
//!    同一时刻只保留一个等待任务，新任务会让旧任务立刻退出。
//! 6. **平台分支**：纯网络与定时器，没有平台分支。

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Notify;

use crate::release_client::{self, WaitTarget};

/// 进度事件名。
pub const EVENT: &str = "release:wait";
const ROUND: Duration = Duration::from_secs(3);
/// 这么久还没探到停止，多半是服务端没真的重启（脚本没跑起来）。
const NOT_DOWN_AFTER: Duration = Duration::from_secs(120);
const GIVE_UP_AFTER: Duration = Duration::from_secs(15 * 60);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    /// 等待停止。
    Waiting,
    /// 已停止，等待启动。
    Down,
    /// 已重启。
    Up,
    /// 一直没停止，可能没有重启。
    NotDown,
    /// 停止后 15 分钟内没有启动完成。
    Timeout,
    /// 用户停止了等待。
    Cancelled,
}

impl Phase {
    pub fn done(self) -> bool {
        matches!(
            self,
            Phase::Up | Phase::NotDown | Phase::Timeout | Phase::Cancelled
        )
    }
}

/// 一次探测后的状态迁移。`elapsed` 从发出重启命令算起。
pub fn next(phase: Phase, up: bool, elapsed: Duration) -> Phase {
    match phase {
        Phase::Waiting if !up => Phase::Down,
        Phase::Waiting if elapsed > NOT_DOWN_AFTER => Phase::NotDown,
        Phase::Down if up => Phase::Up,
        p if !p.done() && elapsed > GIVE_UP_AFTER => Phase::Timeout,
        p => p,
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetState {
    pub label: String,
    pub phase: Phase,
    /// 到达终态时的用时（毫秒）。
    pub done_ms: Option<u64>,
}

/// [`EVENT`] 的载荷。前端只认 `run` 最大的那一轮，旧轮次的事件丢弃。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WaitEvent {
    pub run: u64,
    pub elapsed_ms: u64,
    pub targets: Vec<TargetState>,
    pub finished: bool,
}

/// 当前有效的轮次。任何一次开始或取消都会加一，让正在跑的任务发现自己过期。
static RUN: AtomicU64 = AtomicU64::new(0);

fn wake() -> &'static Notify {
    static WAKE: OnceLock<Notify> = OnceLock::new();
    WAKE.get_or_init(Notify::new)
}

fn is_current(run: u64) -> bool {
    RUN.load(Ordering::SeqCst) == run
}

/// 开始等待，返回轮次。没有目标时不启动任务。
pub fn start(app: AppHandle, targets: Vec<WaitTarget>) -> Option<u64> {
    if targets.is_empty() {
        return None;
    }
    let run = RUN.fetch_add(1, Ordering::SeqCst) + 1;
    wake().notify_waiters();
    tauri::async_runtime::spawn(watch(app, run, targets));
    Some(run)
}

/// 停止当前等待：任务在睡眠或探测中都会立刻醒来，发一条 `cancelled` 后退出。
pub fn cancel() {
    RUN.fetch_add(1, Ordering::SeqCst);
    wake().notify_waiters();
}

async fn watch(app: AppHandle, run: u64, targets: Vec<WaitTarget>) {
    let started = Instant::now();
    let mut states: Vec<TargetState> = targets
        .iter()
        .map(|t| TargetState {
            label: t.label.to_string(),
            phase: Phase::Waiting,
            done_ms: None,
        })
        .collect();
    let client = match release_client::probe_client() {
        Ok(c) => c,
        Err(e) => {
            log::warn!("重启等待没能启动：{e}");
            return finish(&app, run, started, states, Phase::Cancelled);
        }
    };
    emit(&app, run, started, &states, false);
    loop {
        // 先登记唤醒再查轮次：否则「查完还是当前、恰好此刻被取消」那一下唤醒会丢。
        let woken = wake().notified();
        tokio::pin!(woken);
        woken.as_mut().enable();
        if !is_current(run) {
            return finish(&app, run, started, states, Phase::Cancelled);
        }
        tokio::select! {
            _ = tokio::time::sleep(ROUND) => {}
            _ = woken.as_mut() => {}
        }
        if !is_current(run) {
            return finish(&app, run, started, states, Phase::Cancelled);
        }
        let pending: Vec<usize> = (0..states.len())
            .filter(|&i| !states[i].phase.done())
            .collect();
        let probes = futures_util::future::join_all(
            pending
                .iter()
                .map(|&i| release_client::is_up(&client, &targets[i].url)),
        );
        let woken = wake().notified();
        tokio::pin!(woken);
        woken.as_mut().enable();
        if !is_current(run) {
            return finish(&app, run, started, states, Phase::Cancelled);
        }
        let ups = tokio::select! {
            ups = probes => ups,
            _ = woken => return finish(&app, run, started, states, Phase::Cancelled),
        };
        let elapsed = started.elapsed();
        for (&i, up) in pending.iter().zip(ups) {
            let phase = next(states[i].phase, up, elapsed);
            if phase.done() {
                states[i].done_ms = Some(elapsed.as_millis() as u64);
            }
            states[i].phase = phase;
        }
        if states.iter().all(|s| s.phase.done()) {
            notify_if_away(&app, &states);
            return emit(&app, run, started, &states, true);
        }
        emit(&app, run, started, &states, false);
    }
}

/// 把还没到终态的目标标成 `phase`，发最后一条事件。
fn finish(app: &AppHandle, run: u64, started: Instant, mut states: Vec<TargetState>, phase: Phase) {
    for s in states.iter_mut().filter(|s| !s.phase.done()) {
        s.phase = phase;
    }
    emit(app, run, started, &states, true);
}

fn emit(app: &AppHandle, run: u64, started: Instant, states: &[TargetState], finished: bool) {
    let event = WaitEvent {
        run,
        elapsed_ms: started.elapsed().as_millis() as u64,
        targets: states.to_vec(),
        finished,
    };
    if let Err(e) = app.emit(EVENT, event) {
        log::warn!("推送重启等待进度失败：{e}");
    }
}

/// 窗口不在前台时用桌面通知告知结果；在前台时补丁页横幅已经足够。
fn notify_if_away(app: &AppHandle, states: &[TargetState]) {
    let focused = app
        .get_webview_window("main")
        .and_then(|w| w.is_focused().ok())
        .unwrap_or(false);
    if !focused {
        crate::notify_toast(app, &summary(states));
    }
}

/// 托盘通知文案：每个系统一句。
pub fn summary(states: &[TargetState]) -> String {
    let parts: Vec<String> = states
        .iter()
        .map(|s| {
            let secs = s.done_ms.unwrap_or(0) / 1000;
            let what = match s.phase {
                Phase::Up => format!("已重启，用时 {} 分 {} 秒", secs / 60, secs % 60),
                Phase::NotDown => "2 分钟内没有停止，可能没有重启".to_string(),
                Phase::Timeout => "15 分钟内没有启动完成".to_string(),
                Phase::Cancelled => "已停止等待".to_string(),
                Phase::Waiting | Phase::Down => "仍在等待".to_string(),
            };
            format!("{}：{what}", s.label)
        })
        .collect();
    format!("测试环境重启结果。{}", parts.join("；"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const S: fn(u64) -> Duration = Duration::from_secs;

    #[test]
    fn 先停止再启动才算重启完成() {
        assert_eq!(
            next(Phase::Waiting, true, S(3)),
            Phase::Waiting,
            "旧进程还活着不算启动"
        );
        assert_eq!(next(Phase::Waiting, false, S(6)), Phase::Down);
        assert_eq!(next(Phase::Down, false, S(60)), Phase::Down);
        assert_eq!(next(Phase::Down, true, S(200)), Phase::Up);
    }

    #[test]
    fn 两分钟没停止判可能没重启() {
        assert_eq!(
            next(Phase::Waiting, true, S(120)),
            Phase::Waiting,
            "正好 120 秒还不判"
        );
        assert_eq!(next(Phase::Waiting, true, S(121)), Phase::NotDown);
        assert_eq!(
            next(Phase::Waiting, false, S(121)),
            Phase::Down,
            "来得晚的停止仍然认"
        );
    }

    #[test]
    fn 停止后_15_分钟没启动判超时() {
        assert_eq!(next(Phase::Down, false, S(900)), Phase::Down);
        assert_eq!(next(Phase::Down, false, S(901)), Phase::Timeout);
    }

    #[test]
    fn 终态不再变化() {
        for p in [Phase::Up, Phase::NotDown, Phase::Timeout, Phase::Cancelled] {
            assert_eq!(next(p, false, S(2000)), p);
            assert_eq!(next(p, true, S(2000)), p);
        }
    }

    #[test]
    fn 通知文案每个系统一句() {
        let states = [
            TargetState {
                label: "主系统".into(),
                phase: Phase::Up,
                done_ms: Some(221_000),
            },
            TargetState {
                label: "副系统".into(),
                phase: Phase::NotDown,
                done_ms: Some(123_000),
            },
        ];
        assert_eq!(
            summary(&states),
            "测试环境重启结果。主系统：已重启，用时 3 分 41 秒；副系统：2 分钟内没有停止，可能没有重启"
        );
    }
}
