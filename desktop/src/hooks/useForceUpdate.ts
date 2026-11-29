import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "../lib/tauri";

/**
 * 后端 `check_update_policy` 的返回（见 `commands/update_policy.rs`）。
 *
 * `mandatory` 只会在「远端/缓存策略合法 + enforced + 已过缓冲期 + 当前版本低于门槛」
 * 四条同时成立时为 true。网络失败、文件缺失、字段非法一律 false —— 判定在 Rust 侧，
 * 前端不做二次推理，否则「哪一层说了算」就说不清了。
 */
export interface ForceUpdateVerdict {
  mandatory: boolean;
  currentVersion: string;
  latestVersion?: string | null;
  minSupportedVersion?: string | null;
  /** 强制遮罩上展示给用户的原因 */
  message?: string | null;
  /** 缓冲截止时间；到点后 same 策略会转为 mandatory */
  graceUntil?: string | null;
  expiresAt?: string | null;
  /** network / cache / network-miss / invalid / skip，仅用于排查 */
  source?: string;
}

/** 轮询间隔。与 cc-bridge 对齐：5 分钟对本机资源可忽略，又能在撤销后及时放开。 */
const POLICY_INTERVAL_MS = 5 * 60_000;
/** 窗口重新可见时的最小间隔，避免 Alt-Tab 反复触发。 */
const MIN_GAP_MS = 60_000;

/**
 * 拉取并跟踪「是否必须更新」。
 *
 * 为什么轮询而不是只查一次：`graceUntil` 到点、发布方撤销强制，都会在软件开着的时候
 * 发生。只查一次的话，前者要等用户重启才生效，后者要等重启才解除 —— 两个方向都是
 * 用户不可接受的。
 */
export function useForceUpdate() {
  const [verdict, setVerdict] = useState<ForceUpdateVerdict | null>(null);
  const [checking, setChecking] = useState(false);
  const inFlight = useRef(false);
  const lastAt = useRef(0);

  const refresh = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    lastAt.current = Date.now();
    setChecking(true);
    try {
      const next = await invoke<ForceUpdateVerdict>("check_update_policy");
      setVerdict(next);
    } catch (e) {
      // 后端已把网络/签名/结构错误落成「不强制」，能走到这里说明 IPC 本身有问题。
      // fail-open：保留上一次判定，不清空 —— 已下发的强制不该因为一次 IPC 抖动就放开。
      console.warn("[ForceUpdate] 策略检查失败，沿用上次判定:", e);
    } finally {
      inFlight.current = false;
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), POLICY_INTERVAL_MS);
    const onVisible = () => {
      if (!document.hidden && Date.now() - lastAt.current >= MIN_GAP_MS) void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  return { verdict, checking, refresh };
}
