import { useEffect, useRef, useState } from "react";
import { onReleaseWait, releaseWaitCancel, type WaitEvent } from "../lib/release";
import { errorToast } from "../lib/errorToast";

/**
 * 订阅后端的重启等待进度（探测在后端，前端不轮询）。
 * 只认轮次最大的那一轮：新的重启会替掉旧的，旧轮次最后发来的 `cancelled` 不能盖掉新进度。
 */
export function useReleaseWait() {
  const [wait, setWait] = useState<WaitEvent | null>(null);
  const latest = useRef(0);
  useEffect(() => {
    let off: (() => void) | undefined;
    let disposed = false;
    void onReleaseWait((e) => {
      if (e.run < latest.current) return;
      latest.current = e.run;
      setWait(e);
    }).then((unlisten) => {
      if (disposed) unlisten();
      else off = unlisten;
    });
    return () => {
      disposed = true;
      off?.();
    };
  }, []);
  const cancel = () => void releaseWaitCancel().catch((e) => errorToast("停止等待", e));
  return { wait, cancel, dismiss: () => setWait(null) };
}
