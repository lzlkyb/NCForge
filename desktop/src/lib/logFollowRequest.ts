import { useSyncExternalStore } from "react";

let pendingPath: string | null = null;
const listeners = new Set<() => void>();
const snapshot = () => pendingPath;
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export const useLogFollowRequest = () => useSyncExternalStore(subscribe, snapshot, snapshot);

export function requestLogFollow(path: string | null) {
  pendingPath = path;
  listeners.forEach((listener) => listener());
}
