import { applyAppearance } from "../lib/appearance";
import { applyTheme } from "../lib/theme";
import { applyUiDensity } from "../lib/uiDensity";
import { applyMotionPreference } from "../lib/motionPreference";

export type QueryMotionHost = {
  applyAppearance: typeof applyAppearance;
  applyTheme: typeof applyTheme;
  applyUiDensity: typeof applyUiDensity;
  applyMotionPreference: typeof applyMotionPreference;
};

// Reuse the real workbench and its deterministic IPC; this route never mounts in the shipped app.
await import("./db-workbench-review.mjs");
const deadline = Date.now() + 60_000;
while (!document.querySelector(".dbx-res [role='gridcell']")) {
  if (Date.now() > deadline) throw new Error("模拟工作台未能载入，请重新载入设计稿");
  await new Promise(resolve => setTimeout(resolve, 60));
}
const bridge: QueryMotionHost = { applyAppearance, applyTheme, applyUiDensity, applyMotionPreference };
(window as Window & { queryMotionHost?: QueryMotionHost }).queryMotionHost = bridge;
document.documentElement.dataset.queryMotionReady = "true";
window.parent.postMessage({ type: "ncforge-query-motion-ready" }, location.origin);
