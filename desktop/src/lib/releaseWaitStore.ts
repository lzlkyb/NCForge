import { onReleaseWait, releaseWaitCancel, type WaitEvent } from "./release";
import { errorToast } from "./errorToast";

/**
 * 重启等待的全局状态。
 *
 * 等待任务在后端跑，进度事件是全局的；订阅必须活到应用退出，不能跟着补丁页卸载——
 * 否则用户切到「本地改动 / 远端更新」再切回来，横幅就再也收不到事件了。
 * 只认轮次最大的那一轮：新的重启会替掉旧的，旧轮次最后发来的 `cancelled` 不能盖掉新进度。
 */
let current: WaitEvent | null = null;
let latestRun = 0;
/** 全局监听只注册一次；Tauri 的 `listen` 是异步的，重复调用共用同一个 Promise。 */
let watching: Promise<void> | null = null;
let unlisten: (() => void) | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((l) => l());
}

export function subscribeReleaseWait(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export const getReleaseWait = (): WaitEvent | null => current;

/** 注册全局监听（只生效一次）。注册失败时清掉标记，下次挂载还能重试。 */
export function watchReleaseWait(): void {
  if (watching) return;
  watching = onReleaseWait((e) => {
    if (e.run < latestRun) return;
    latestRun = e.run;
    current = e;
    emit();
  }).then(
    (off) => {
      unlisten = off;
    },
    () => {
      watching = null;
    },
  );
}

export function dismissReleaseWait(): void {
  if (current === null) return;
  current = null;
  emit();
}

export function cancelReleaseWait(): void {
  void releaseWaitCancel().catch((e) => errorToast("停止等待", e));
}

/** 测试用：清空模块级状态并注销监听，避免用例之间互相污染。 */
export function __resetReleaseWaitForTest(): void {
  unlisten?.();
  unlisten = null;
  watching = null;
  current = null;
  latestRun = 0;
  listeners.clear();
}
