// 语义着色：把 jdt.ls 0.57 的语义 token 接成 Monaco 的 DocumentSemanticTokensProvider。
//
// 0.57 没有标准 LSP 的 `textDocument/semanticTokens/full`，也没开 draft 的
// `textDocument/semanticHighlighting` 推送；只有 executeCommand
// `java.project.provideSemanticTokens`（返回标准 5 元组增量流，见 `tests/semantic_tokens_live.rs`）。
// 走**拉取**而不是 draft 推送：推送要客户端按行维护缓存、跟着编辑做行位移，错一行就永久错位；
// 拉取整份重算，正好是 Monaco provider 的形状，正确性成本最低。
import { pathOfModel } from "./editorStore";
import { flushDoc, inLangModule, langCapabilityEpoch, langReady, langRequest, onLangReadyChange } from "./lang";
import { monaco } from "./monacoSetup";
import { javaSemanticToken, javaStyledKind, javaStyleFlags } from "./javaColors";
import { workspaceEpoch } from "./workspaceEpoch";
import { invoke } from "./tauri";

export interface SemanticLegend {
  tokenTypes: string[];
  tokenModifiers: string[];
}

type Model = ReturnType<typeof monaco.editor.createModel>;

/**
 * 校验并转成 Monaco 的 `data`：5 元组增量流（Δline, Δstart, length, type, modifiers）。
 * 形状不对就整份丢弃——宁可这次不着色，也不把乱数喂给 Monaco（它会断言/错位）。
 */
export function toTokenData(raw: unknown): Uint32Array | null {
  if (!Array.isArray(raw) || raw.length % 5 !== 0) return null;
  const data = new Uint32Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    const v = raw[i];
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 0xffffffff) return null;
    if (i % 5 === 2 && v === 0) return null; // 长度 0 的 token 非法
    data[i] = v;
  }
  return data;
}

/** 校验服务端图例，保留线上的索引顺序。 */
export function parseLegend(v: unknown): SemanticLegend | null {
  const o = v as { tokenTypes?: unknown; tokenModifiers?: unknown } | null;
  const strings = (x: unknown): x is string[] =>
    Array.isArray(x) && x.every((s) => typeof s === "string");
  if (!o || !strings(o.tokenTypes) || !strings(o.tokenModifiers)) return null;
  if (o.tokenTypes.length === 0) return null;
  return { tokenTypes: o.tokenTypes, tokenModifiers: o.tokenModifiers };
}

function modifierBit(legend: SemanticLegend, modifier: string): number {
  const i = legend.tokenModifiers.indexOf(modifier);
  return i < 0 || i > 31 ? 0 : 1 << i;
}

/** 每个文件最近一次的结果，按 model 版本号复用（Monaco 会因配置/语言变化重复询问）。 */
const cache = new WeakMap<Model, { version: number; session: number; workspace: number; data: Uint32Array }>();
const changeListeners = new Set<() => void>();
let legend: SemanticLegend | null = null;
let provider: monaco.languages.DocumentSemanticTokensProvider | null = null;
let pending: Promise<void> | null = null;
let wired = false;

function fireChange(): void {
  changeListeners.forEach((cb) => cb());
}

async function fetchLegend(): Promise<SemanticLegend | null> {
  const res = await langRequest<unknown>(
    "workspace/executeCommand",
    null,
    { command: "java.project.getSemanticTokensLegend", arguments: [] },
    15_000,
  ).catch(() => null);
  return parseLegend(res);
}

function makeProvider(l: SemanticLegend): monaco.languages.DocumentSemanticTokensProvider {
  const staticBit = modifierBit(l, "static");
  const readonlyBit = modifierBit(l, "readonly");
  const deprecatedBit = modifierBit(l, "deprecated");
  const types: string[] = [];
  const variants = (kind: string) => javaStyleFlags.map(([isStatic, isDeprecated]) => {
    const token = javaSemanticToken(javaStyledKind(kind, isStatic, isDeprecated));
    const index = types.indexOf(token);
    return index >= 0 ? index : types.push(token) - 1;
  });
  const roles = l.tokenTypes.map(type => {
    if (type === "property") return variants("field");
    if (type === "member" || type === "function") return variants("method");
    return variants(type);
  });
  const constants = variants("constant");
  return {
    getLegend: () => ({ tokenTypes: types, tokenModifiers: [] }),
    provideDocumentSemanticTokens: async (model, _lastResultId, cancel) => {
      const path = pathOfModel(model);
      if (!path || !langReady() || !inLangModule(path)) return null;
      // 版本要在发请求**之前**取：等回复期间再编辑，结果对应的是旧文本，不能记到新版本上
      const version = model.getVersionId();
      const session = langCapabilityEpoch();
      const workspace = workspaceEpoch();
      const current = () => !cancel.isCancellationRequested && !model.isDisposed()
        && model.getVersionId() === version && langCapabilityEpoch() === session
        && workspaceEpoch() === workspace && langReady() && inLangModule(path);
      if (!current()) return null;
      const hit = cache.get(model);
      if (hit?.version === version && hit.session === session && hit.workspace === workspace) {
        return { resultId: String(version), data: hit.data };
      }
      const synced = await flushDoc(path).then(() => true, () => false);
      if (!synced || !current()) return null;
      const res = await invoke<{ data?: unknown }>("lang_semantic_tokens", { path }).catch(() => null);
      if (!current()) return null;
      const data = toTokenData(res?.data);
      if (!data) return null;
      let line = 1, column = 1, previousEnd = 1, maxColumn = model.getLineMaxColumn(1);
      const lines = model.getLineCount();
      for (let i = 0; i < data.length; i += 5) {
        if (data[i]) {
          line += data[i];
          if (line > lines) return null;
          column = previousEnd = 1;
          maxColumn = model.getLineMaxColumn(line);
        }
        column += data[i + 1];
        const end = column + data[i + 2];
        const type = data[i + 3], modifiers = data[i + 4];
        if (!roles[type] || column < previousEnd || end > maxColumn) return null;
        previousEnd = end;
        const isStatic = !!(modifiers & staticBit);
        const isDeprecated = !!(modifiers & deprecatedBit);
        const role = (l.tokenTypes[type] === "property" && isStatic && (modifiers & readonlyBit)) ? constants : roles[type];
        data[i + 3] = role[Number(isStatic) + 2 * Number(isDeprecated)];
        data[i + 4] = 0;
      }
      cache.set(model, { version, session, workspace, data });
      return { resultId: String(version), data };
    },
    // resultId 只是 model 版本号，服务端没有要回收的资源
    releaseDocumentSemanticTokens: () => {},
    onDidChange: (cb) => {
      changeListeners.add(cb);
      return { dispose: () => changeListeners.delete(cb) };
    },
  };
}

/** 取 legend 并注册 provider（幂等）。legend 拿不到就不注册：类型索引对不上会全歪。 */
function ensureProvider(): Promise<void> {
  if (provider) return Promise.resolve();
  if (pending) return pending;
  pending = (async () => {
    const l = legend ?? (await fetchLegend());
    if (!l) return;
    legend = l;
    provider = makeProvider(l);
    monaco.languages.registerDocumentSemanticTokensProvider("java", provider);
  })().finally(() => {
    pending = null;
  });
  return pending;
}

/**
 * 应用启动后调用一次（幂等）：服务就绪后注册 provider；服务切换后旧缓存失效并通知 Monaco 重取
 * （否则标签页里会一直挂着旧会话的颜色）。
 */
export function initSemanticTokens(): void {
  if (wired) return;
  wired = true;
  onLangReadyChange((ready) => {
    if (ready) {
      // 就绪时也要通知一次：服务重启后旧缓存失效，不主动重拉的话 Monaco 会一直
      // 保持「无 token」状态，直到用户下一次改动文件。
      void ensureProvider().then(() => fireChange());
      return;
    }
    fireChange();
  });
}
