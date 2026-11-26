// Error Lens：把诊断直接写到行尾（IDEA 的「行内错误提示」/ VS Code 的 Error Lens 插件）。
//
// 数据源就是 `diagStore` 里那份（与「问题」面板、波浪线同一个快照），所以三处永远一致。
// 这里只做「快照 → Monaco 装饰」，不发起任何请求。
//
// 与波浪线的关系：两者都留着，但提供开关。波浪线看位置、行尾看内容，各有用处；
// 觉得吵的人可以关掉行尾（设置 → 编辑器 → 行尾诊断）。
//
// 视口窗口化：早期实现按文件顺序取前 300 条，光标滚到第 300 条之后时「眼前有错但行尾没提示」，
// 而且不报错、不自愈。现在先按「视口上下各一屏」过滤再接 300 的顶，滚动时节流重算。
import { monaco } from "./monacoSetup";
import { pathOfModel } from "./editorStore";
import { getCodeDiagsForPath, subscribeCodeDiags, type CodeDiag } from "./diagStore";
import { getEditorPrefs, PREFS_EVENT } from "./editorPrefs";
import { diagnosticSummaries } from "./diagnosticSummary";

/** 视口外上下各留一屏：滚动时内容已经在手上，不用等它进屏幕才出现。 */
const WINDOW_MARGIN_SCREENS = 1;
/** 极端情况（一屏内就有上千条诊断）仍然截顶：几千个装饰会把渲染拖住（面板仍有完整清单）。 */
const MAX_DECORATIONS = 300;
const SCROLL_DEBOUNCE_MS = 120;

type Editor = ReturnType<typeof monaco.editor.create>;

/** 当前视口 ± 一屏的行区间；拿不到视口（还没布局）时返回 null，退化成整份文件。 */
function lineWindow(editor: Editor): [number, number] | null {
  const ranges = editor.getVisibleRanges();
  const first = ranges[0];
  if (!first) return null;
  const start = first.startLineNumber;
  const end = ranges[ranges.length - 1].endLineNumber;
  const margin = Math.max(1, end - start + 1) * WINDOW_MARGIN_SCREENS;
  return [Math.max(1, start - margin), end + margin];
}

/**
 * 给一个编辑器挂上行尾诊断，返回清理函数。
 *
 * 监听四件事：诊断变化、切 model（换文件）、偏好变化（开关）、视口变化（滚动/改尺寸）。
 * 切 model 必须重建装饰集合——装饰挂在具体 model 上，换文件后旧集合不会跟着走。
 */
export function attachErrorLens(editor: Editor): () => void {
  // Monaco 的装饰集合只有 clear / set（没有 dispose）：清空即释放
  let current: ReturnType<Editor["createDecorationsCollection"]> | null = null;
  let previousModel: ReturnType<Editor["getModel"]> | undefined;
  let previousDiags: CodeDiag[] | undefined;
  let previousEnabled: boolean | undefined;
  let previousWindow = "";

  const clear = () => {
    current?.clear();
    current = null;
  };

  const apply = () => {
    const model = editor.getModel();
    const enabled = getEditorPrefs().errorLens;
    const path = model ? pathOfModel(model) : undefined;
    const diagnostics = path ? getCodeDiagsForPath(path) : undefined;
    const window = enabled ? lineWindow(editor) : null;
    const windowKey = window ? `${window[0]}-${window[1]}` : "";
    if (model === previousModel && diagnostics === previousDiags && enabled === previousEnabled && windowKey === previousWindow) return;
    // 换 model 才需要丢集合；滚动只换内容，复用同一个集合（每次新建会闪）
    if (model !== previousModel) clear();
    previousModel = model; previousDiags = diagnostics; previousEnabled = enabled; previousWindow = windowKey;
    if (!model || !path || !enabled || !diagnostics) { clear(); return; }
    const scoped = window ? diagnostics.filter((d) => d.line >= window[0] && d.line <= window[1]) : diagnostics;
    const list = diagnosticSummaries(scoped, MAX_DECORATIONS);
    if (list.length === 0) { clear(); return; }
    const decorations = list.map((d) => ({
      range: new monaco.Range(d.line, 1, d.line, 1),
      options: {
        // 不整行高亮：NC 代码里注释和语句挤在一行的情况很常见，整行染红反而看不清哪句错
        isWholeLine: false,
        after: {
          content: `  ${d.summary}`,
          inlineClassName: `ncforge-lens ncforge-lens-${d.severity}`,
        },
        hoverMessage: { value: d.detail },
        overviewRuler: undefined,
        zIndex: 1,
      },
    }));
    current ??= editor.createDecorationsCollection();
    current.set(decorations);
  };

  apply();
  const offDiag = subscribeCodeDiags(apply);
  const offModel = editor.onDidChangeModel(apply);
  const offPrefs = () => apply();
  window.addEventListener(PREFS_EVENT, offPrefs);
  // 滚动回调里不做重活：只排一次节流，真正的重算留在 120ms 后
  let scrollTimer = 0;
  const onViewportChange = () => {
    window.clearTimeout(scrollTimer);
    scrollTimer = window.setTimeout(() => { scrollTimer = 0; apply(); }, SCROLL_DEBOUNCE_MS);
  };
  const offScroll = editor.onDidScrollChange(onViewportChange);
  const offLayout = editor.onDidLayoutChange(onViewportChange);
  return () => {
    offDiag();
    offModel.dispose();
    offScroll.dispose();
    offLayout.dispose();
    window.removeEventListener(PREFS_EVENT, offPrefs);
    window.clearTimeout(scrollTimer);
    clear();
  };
}
