import { setTextRenderDegraded } from "./fonts";
import { invoke } from "./tauri";

/** 后端探测结果。`null` = 读不到（非 Windows 或查询失败），**不是**「已关闭」。 */
export interface TextRenderQuality {
  fontSmoothing: boolean | null;
  remoteSession: boolean | null;
}

const CACHE_KEY = "ncforge.textRender.v1";
/** 首次启动的探测上限：超过就先用默认字体渲染，探测结果稍后自己落地。 */
const PROBE_TIMEOUT_MS = 400;

/**
 * 系统关掉字体平滑时，WebView2（Chromium）只能走灰度抗锯齿——DirectWrite 退到
 * `antialiasing=false`，而且**没有命令行开关能绕过**（`--disable-lcd-text` 只会更差）。
 * JetBrains Runtime 自己决定 AA 模式，不读这个设置，所以同一台机器上 DataGrip 清晰、
 * 我们发虚。
 *
 * 实测（灰度下，13px 中文）：Noto Sans SC 的半透明边缘像素占 10.8%、纯黑实心只有
 * 1.5%；Microsoft YaHei UI 分别是 6.6% 和 2.7%。发虚就来自这些半透明边缘，所以退化
 * 时把 UI 字体族切到系统雅黑：字号不变（零布局风险）、可逆、直击根因。
 */
export function applyTextRenderQuality(quality: TextRenderQuality | null): void {
  const root = document.documentElement;
  // 未知不等于关闭：读不到就保持默认字体，不猜。
  if (quality?.fontSmoothing !== false) {
    delete root.dataset.textRender;
    setTextRenderDegraded(false);
    return;
  }
  root.dataset.textRender = "grayscale";
  // canvas 测量与 Monaco 用的是 JS 侧的字体族，必须与 CSS 同步换，否则列宽会算错。
  setTextRenderDegraded(true);
}

function readCache(): TextRenderQuality | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<TextRenderQuality>;
    if (typeof parsed?.fontSmoothing !== "boolean") return null;
    return { fontSmoothing: parsed.fontSmoothing, remoteSession: parsed.remoteSession ?? null };
  } catch {
    // 坏值当没有缓存：探测会重新写一份。
    return null;
  }
}

/** 探测一次并落地。失败保持默认字体，不缓存失败结果。 */
export async function detectTextRenderQuality(): Promise<void> {
  try {
    const quality = await invoke<TextRenderQuality>("text_render_quality");
    applyTextRenderQuality(quality);
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(quality));
    } catch {
      // 隐私模式等写不进去：下次启动多探一次而已，不影响正确性。
    }
  } catch {
    applyTextRenderQuality(null);
  }
}

/**
 * 启动时调一次，`render` 之前。
 *
 * 有缓存就**同步**生效，首帧字体就是对的，不会出现「先 Noto 再跳雅黑」的闪动；
 * 同时仍异步再探一次（用户可能中途改过系统设置）。没有缓存（首次运行）才等探测，
 * 且带超时——探测卡住不该拖住首帧。
 */
export async function bootstrapTextRenderQuality(): Promise<void> {
  const cached = readCache();
  applyTextRenderQuality(cached);
  const probe = detectTextRenderQuality();
  if (cached) {
    void probe;
    return;
  }
  await Promise.race([probe, new Promise(resolve => setTimeout(resolve, PROBE_TIMEOUT_MS))]);
}
