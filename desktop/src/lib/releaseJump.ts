import { showWorkbenchDocument } from "./dockEvents";

// 页面首次进入时会懒加载，先保留路径，待发版页激活后再消费。
let pending: { path: string; launch: boolean; description?: string } | null = null;
export function openReleasePage(path: string, launch = false, description?: string) {
  pending = { path, launch, description };
  window.dispatchEvent(new CustomEvent("ncforge-navigate", { detail: "release" }));
  showWorkbenchDocument();
}
export function takeReleasePackage() {
  const path = pending;
  pending = null;
  return path;
}
