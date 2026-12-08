import { codeFontFamily, uiFontFamily } from "./fonts";

/** Version the fixed text and geometry together so two machines measure the same specimen. */
export const DISPLAY_REFERENCE_VERSION = 1;
export const DISPLAY_SAMPLES = {
  latin: "NCForge SQL 0123456789 Il1 O0 SELECT",
  chinese: "数据库连接查询结果中文",
};
export const DISPLAY_WEIGHTS = [400, 500, 600] as const;

export function measureDisplayReference() {
  let context: CanvasRenderingContext2D | null = null;
  try { context = document.createElement("canvas").getContext("2d"); } catch { /* Keep unavailable metrics explicit. */ }
  return {
    version: DISPLAY_REFERENCE_VERSION,
    // 字体族随渲染能力变（系统关掉字体平滑时切雅黑，见 lib/textRender.ts），
    // 所以**同版本号不代表同字体**：两台机器对比诊断前先看这里，否则会把字体
    // 差异当成度量异常。
    families: { interface: uiFontFamily(), code: codeFontFamily() },
    metrics: ([['interface', uiFontFamily()], ['code', codeFontFamily()]] as const).flatMap(([role, family]) =>
      DISPLAY_WEIGHTS.map(weight => {
        if (context) context.font = `${weight} 13px ${family}`;
        return { role, weight, fontSize: 13,
          latinWidth: context?.measureText(DISPLAY_SAMPLES.latin).width ?? null,
          chineseWidth: context?.measureText(DISPLAY_SAMPLES.chinese).width ?? null };
      })),
  };
}
