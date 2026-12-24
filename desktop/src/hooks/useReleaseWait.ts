import { useEffect, useSyncExternalStore } from "react";
import {
  cancelReleaseWait,
  dismissReleaseWait,
  getReleaseWait,
  subscribeReleaseWait,
  watchReleaseWait,
} from "../lib/releaseWaitStore";

/**
 * 订阅后端的重启等待进度（探测在后端，前端不轮询）。
 * 状态放在 `releaseWaitStore`：补丁页切到其他子视图会卸载，进度不能跟着丢；
 * 全局监听只注册一次，事件始终有人接。
 */
export function useReleaseWait() {
  useEffect(() => {
    watchReleaseWait();
  }, []);
  const wait = useSyncExternalStore(subscribeReleaseWait, getReleaseWait);
  return { wait, cancel: cancelReleaseWait, dismiss: dismissReleaseWait };
}
