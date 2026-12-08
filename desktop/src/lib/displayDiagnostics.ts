import { codeFontFamily, uiFontFamily } from "./fonts";
import { DISPLAY_SAMPLES as SAMPLES, measureDisplayReference } from "./displayReference";

// Fixed samples keep customer SQL, source code and connection names out of the package.
const SURFACES = [
  ["interface", "body"],
  ["editor", ".monaco-editor .view-lines"],
  ["grid", ".dbx-grid"],
  ["gridCell", ".dbx-grid .dbx-gc"],
] as const;
const FAMILIES = ["Noto Sans SC", "JetBrains Mono"] as const;

function loadedFaces(fonts: FontFaceSet) {
  const faces: { family: string; status: string; weight: string; style: string }[] = [];
  fonts.forEach(face => {
    const family = face.family.replace(/["']/g, "");
    if (FAMILIES.some(name => name === family)) {
      // Noto is split by Unicode range; only keep faces used or rejected by this session.
      if (face.status !== "unloaded") faces.push({ family, status: face.status, weight: face.weight, style: face.style });
    }
  });
  return { faces: faces.slice(0, 128), truncated: faces.length > 128 };
}

function surfaces() {
  let context: CanvasRenderingContext2D | null = null;
  try { context = document.createElement("canvas").getContext("2d"); } catch { /* Metrics stay unknown on unsupported hosts. */ }
  return SURFACES.map(([role, selector]) => {
    const element = [...document.querySelectorAll(selector)].find(node => node.getClientRects().length > 0);
    if (!element) return { role, present: false };
    const style = getComputedStyle(element);
    if (context) context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    return {
      role, present: true, requestedFamily: style.fontFamily, fontSize: parseFloat(style.fontSize),
      fontWeight: style.fontWeight, fontStyle: style.fontStyle, lineHeight: style.lineHeight,
      letterSpacing: style.letterSpacing, textRendering: style.textRendering,
      fontSmoothing: style.getPropertyValue("-webkit-font-smoothing"),
      transform: style.transform, cssZoom: style.getPropertyValue("zoom"), opacity: parseFloat(style.opacity),
      // Family and widths are evidence of CSS/metrics, not proof of the font selected for every glyph.
      latinWidth: context?.measureText(SAMPLES.latin).width ?? null,
      chineseWidth: context?.measureText(SAMPLES.chinese).width ?? null,
    };
  });
}

async function probeFonts(fonts: FontFaceSet, timeoutMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const load = Promise.all(FAMILIES.map(async family => {
      try {
        const matched = await fonts.load(`13px "${family}"`, family === "Noto Sans SC" ? SAMPLES.chinese : SAMPLES.latin);
        return { family, status: matched.length ? "loaded" : "missing", matchedFaces: matched.length };
      } catch { return { family, status: "error", matchedFaces: 0 }; }
    })).then(probes => ({ status: "complete", probes }));
    return await Promise.race([load, new Promise<{ status: string; probes: [] }>(resolve => {
      timer = setTimeout(() => resolve({ status: "timeout", probes: [] }), timeoutMs);
    })]);
  } finally { clearTimeout(timer); }
}

/** Export-time only: bounded font probes, fixed selectors and no DOM text or local-storage dump. */
export async function collectDisplayDiagnostics(timeoutMs = 1200) {
  try {
    const fonts = document.fonts;
    const initialFaces = fonts ? loadedFaces(fonts) : null;
    const initialStatus = fonts?.status ?? null;
    const capturedSurfaces = surfaces();
    const viewport = window.visualViewport;
    const snapshot = {
      captureStatus: "ok", devicePixelRatio: window.devicePixelRatio,
      viewport: { width: window.innerWidth, height: window.innerHeight, scale: viewport?.scale ?? null,
        visualWidth: viewport?.width ?? null, visualHeight: viewport?.height ?? null },
      screen: { width: screen.width, height: screen.height, colorDepth: screen.colorDepth, pixelDepth: screen.pixelDepth },
      build: { mode: import.meta.env.MODE, entryAsset: [...document.scripts].map(script =>
        script.src.split(/[/?#]/).find(part => /^index-[a-zA-Z0-9_-]+\.js$/.test(part))).find(Boolean) ?? null },
      defaults: { uiFamily: uiFontFamily(), codeFamily: codeFontFamily(),
        // "grayscale" = 系统关了字体平滑，已切系统雅黑补偿（见 lib/textRender.ts）。
        textRender: document.documentElement.dataset.textRender ?? null },
      surfaces: capturedSurfaces,
      referenceBeforeProbe: measureDisplayReference(),
    };
    const probe = fonts ? await probeFonts(fonts, timeoutMs) : { status: "unsupported", probes: [] };
    return { ...snapshot, referenceAfterProbe: measureDisplayReference(), fonts: { apiSupported: !!fonts, initialStatus, initialFaces, probe,
      finalStatus: fonts?.status ?? null, finalFaces: fonts ? loadedFaces(fonts) : null } };
  } catch { return { captureStatus: "unavailable" }; }
}
