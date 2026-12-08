import { setTextRenderDegraded } from "./fonts";
import { invoke } from "./tauri";

/** 后端探测结果。`null` = 读不到（非 Windows 或查询失败），**不是**「已关闭」。 */
export interface TextRenderQuality {
  fontSmoothing: boolean | null;
  remoteSession: boolean | null;
}

const CACHE_KEY = "ncforge.textRender.v1";

/**
 * 问题机器诊断显示字体平滑关闭、处于 RDP 会话，而字体资源加载正常。
 * 据此在字体平滑明确关闭时选择系统雅黑，不修改用户系统设置。
 * `grayscale` 是本应用策略标识，不表示诊断已测得该机器的像素抗锯齿模式；
 * 同机 DataGrip 清晰的具体渲染机制也尚未通过现场探针确认。
 *
 * 本机 `--disable-lcd-text` 模拟下，13px 中文的 Noto Sans SC 半透明边缘像素占
 * 10.8%、纯黑实心 1.5%；Microsoft YaHei UI 分别为 6.6% / 2.7%。该对照支持尝试
 * 切换字体族，不等价于问题机器验收。字号不变，切换时同步失效旧字体度量缓存。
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

/** 探测一次并落地。查询失败保留当前字体，不缓存失败结果。 */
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
    // 暂时查询失败不是新证据：保留已应用的缓存；没有缓存时本来就是默认字体。
  }
}

/**
 * 启动时调一次，`render` 之前。
 *
 * 缓存（如有）先**同步**生效，避免已知字体状态闪动；无论有无缓存，系统探测都在后台运行，
 * 不阻塞首帧。探测完成后可通过 fonts 的订阅通知，让已挂载的 Monaco 与测量缓存同步更新。
 */
export function bootstrapTextRenderQuality(): void {
  applyTextRenderQuality(readCache());
  void detectTextRenderQuality();
}
