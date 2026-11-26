import type { editor } from "monaco-editor";
import { currentDocumentOutline, OUTLINE_READY } from "./documentOutlineModel";
import { getEditorPrefs, PREFS_EVENT } from "./editorPrefs";
import type { FlatSymbol } from "./symbols";

/** LSP SymbolKind：Package 4 / Class 5 / Method 6 / Constructor 9 / Enum 10 / Interface 11 / Function 12 / Namespace 3 */
const CONTAINER_KINDS = new Set([3, 4, 5, 10, 11]);
const CALLABLE_KINDS = new Set([6, 9, 12]);
/** 最多三行：类 → 内部类 → 方法。再多会压掉正文（一屏 30 行时三行已是 10%）。 */
const MAX_ROWS = 3;

/**
 * 光标行所在的最内层符号链，外层在前。
 *
 * 不能直接用 Monaco 原生 stickyScroll：它是「由外向内截断」，在类里滚到方法中部时留下的是类，
 * 而我们要的是「类 + 方法」两行（见 `editorPrefs.ts` 里 Java 关掉原生粘性滚动的原因）。
 * 同 depth 只留跨度最小（最贴近光标）的那个，避免同级兄弟节点一起塞进来。
 */
export function stickyJavaScope(symbols: readonly FlatSymbol[], top: number): FlatSymbol[] {
  const byDepth = new Map<number, FlatSymbol>();
  for (const symbol of symbols) {
    if (!CONTAINER_KINDS.has(symbol.kind) && !CALLABLE_KINDS.has(symbol.kind)) continue;
    if (!(symbol.line < top && top <= symbol.endLine)) continue;
    const prev = byDepth.get(symbol.depth);
    // 同 depth 偶尔有重叠候选（兄弟方法范围互不相交，但 outline 的 endLine 可能算宽），取跨度最小的
    if (!prev || symbol.endLine - symbol.line < prev.endLine - prev.line) byDepth.set(symbol.depth, symbol);
  }
  return [...byDepth.entries()].sort((a, b) => a[0] - b[0]).map(([, symbol]) => symbol).slice(-MAX_ROWS);
}

export function attachJavaStickyScope(view: editor.IStandaloneCodeEditor, path: string): () => void {
  const node = document.createElement("div");
  node.className = "wb-java-sticky";
  node.hidden = true;
  const widget: editor.IOverlayWidget = {
    getId: () => "ncforge.java.sticky",
    getDomNode: () => node,
    getPosition: () => ({ preference: { top: 0, left: 0 } }),
  };
  view.addOverlayWidget(widget);
  let symbols = currentDocumentOutline(path);
  let rendered = "";

  const rebuild = (chain: FlatSymbol[]) => {
    rendered = chain.map((s) => `${s.line}:${s.name}`).join("|");
    node.replaceChildren(...chain.map((symbol, index) => {
      const row = document.createElement("div");
      row.className = "wb-java-sticky-row";
      row.dataset.line = String(symbol.line);
      row.style.paddingInlineStart = `${index * 8}px`;
      row.title = `${symbol.container ? `${symbol.container}.` : ""}${symbol.name}`;
      row.textContent = symbol.name;
      return row;
    }));
  };

  const render = () => {
    const top = view.getVisibleRanges()[0]?.startLineNumber;
    const chain = top && getEditorPrefs().stickyScroll ? stickyJavaScope(symbols, top) : [];
    node.hidden = chain.length === 0;
    if (chain.length === 0) { rendered = ""; return; }
    const key = chain.map((s) => `${s.line}:${s.name}`).join("|");
    if (key !== rendered) rebuild(chain);
    const layout = view.getLayoutInfo();
    const rowHeight = Math.round(getEditorPrefs().fontSize * 1.62);
    node.style.width = `${layout.width - layout.verticalScrollbarWidth}px`;
    node.style.paddingInlineStart = `${layout.contentLeft}px`;
    node.style.height = `${rowHeight * chain.length}px`;
    view.applyFontInfo(node);
  };

  // 钉住的三行必须是可点的：IDEA 点一下跳回类/方法头，这里同样落到符号名行。
  const onClick = (event: MouseEvent) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>(".wb-java-sticky-row");
    const line = Number(row?.dataset.line);
    if (!line) return;
    view.revealLineInCenter(line);
    view.setPosition({ lineNumber: line, column: 1 });
    view.focus();
  };
  // 覆盖在正文上方，滚轮落在这一条时不能失效（否则顶部成了一条滚不动的死区）。
  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    view.setScrollTop(view.getScrollTop() + event.deltaY);
  };
  node.addEventListener("click", onClick);
  node.addEventListener("wheel", onWheel, { passive: false });

  let timer = 0;
  const listeners = [
    view.onDidScrollChange(render),
    view.onDidLayoutChange(render),
    view.onDidChangeConfiguration(render),
    view.onDidChangeModelContent(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { symbols = currentDocumentOutline(path); render(); }, 180);
    }),
  ];
  const refreshOutline = () => { symbols = currentDocumentOutline(path); render(); };
  window.addEventListener(OUTLINE_READY, refreshOutline);
  window.addEventListener(PREFS_EVENT, render);
  render();
  return () => {
    window.removeEventListener(OUTLINE_READY, refreshOutline);
    window.removeEventListener(PREFS_EVENT, render);
    node.removeEventListener("click", onClick);
    node.removeEventListener("wheel", onWheel);
    window.clearTimeout(timer);
    for (const listener of listeners) listener.dispose();
    view.removeOverlayWidget(widget);
  };
}
