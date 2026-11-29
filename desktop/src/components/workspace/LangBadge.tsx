import { useOperations } from "../../lib/operations";
import { Icon } from "../ui/icon";
import { inLangModule, langCacheClear, langCacheStats, refreshLangStatus, restartLang, startLangNow, stopLang, useLangView, type LangCacheStats } from "../../lib/lang";
import { formatBytes } from "../../lib/resource";
import { useState } from "react";
import { Menu, MenuItem } from "../ui/Menu";
import { setLightMode } from "../../lib/lightMode";
import { toast } from "../ui/toast";
import { missingResourceId } from "../../lib/resourceMissing";
import { requestResourceDownload } from "../../lib/resourceActions";

/**
 * 状态栏里的代码智能状态（视觉取自设计稿的 `.ls`：绿点就绪、黄点脉冲忙磌）。
 *
 * 「就绪」后的前 12 秒仍算忙：jdt.ls 还在补算索引，此时的报错不可信，所以不显示。
 */
export function LangBadge({ activePath }: { activePath: string | null }) {
  const v = useLangView();
  const requesting = useOperations().some(o => o.key === "language.control" && (o.state === "running" || o.state === "cancelling"));
  // 索引缓存：一份 = 一个「工程 + 模块」。多项目来回切时它决定「切回去要不要重头索引」，
  // 所以给用户一个看得见、清得掉的入口（不然只能去 AppData 里翻）。
  const [cache, setCache] = useState<LangCacheStats | null>(null);
  const loadCache = () => { void langCacheStats().then(setCache).catch(() => setCache(null)); };
  const clearCache = async () => {
    try {
      const removed = await langCacheClear();
      toast(removed > 0 ? `已清理 ${removed} 份索引缓存` : "没有可清理的索引缓存", "success");
      loadCache();
    } catch (e) {
      toast(`清理索引缓存失败：${String(e)}`, "error");
    }
  };
  // 总开关关掉时不能什么都不显示：用户会以为「跳转/补全坏了」而找不到原因。
  // 做成可点的按钮：状态栏是用户最常看到它的地方，恢复代码智能不该再绕去设置页。
  if (!v.enabled) {
    return (
      <button
        type="button"
        className="wb-status-btn wb-lang"
        data-tone="off"
        title="当前是轻量模式：jdt.ls 与语义着色已暂停，有语法高亮、搜索、编译，没有跳转与补全。点击恢复代码智能"
        onClick={() => {
          void setLightMode(false, activePath).then(
            (r) => toast(r.ok ? "已恢复代码智能" : (r.error ?? "恢复失败"), r.ok ? "success" : "error"),
          );
        }}
      >
        <span className="wb-lang-dot" />
        <span className="wb-lang-text">轻量模式 · 恢复代码智能</span>
      </button>
    );
  }
  if (v.unknown) {
    // 读不到后端状态：不能把上次的「就绪」当事实，也不能当成「已停止」（那会让用户
    // 以为可以安全重启 / 退出）。显示不确定并给一个重试入口，点一下重新查。
    return (
      <button
        type="button"
        className="wb-status-btn wb-lang"
        data-tone="busy"
        title={`${v.message ? `${v.message}\n\n` : ""}读不到代码智能状态：服务可能仍在运行，也可能已经停止。点击重新查询`}
        disabled={requesting}
        aria-busy={requesting}
        onClick={() => {
          void refreshLangStatus().then((ok) => {
            if (!ok) toast("仍读不到代码智能状态，稍后再试", "warning");
          });
        }}
      >
        {requesting && <Icon name="spinner" size={16} className="animate-spin" />}
        <span className="wb-lang-dot" />
        <span className="wb-lang-text">代码智能：状态未知 · 重试</span>
      </button>
    );
  }
  if (v.state === "stopped") {
    // 自动启动关掉时要有个手动入口
    if (v.autoStart || !activePath?.toLowerCase().endsWith(".java")) return null;
    return (
      <button
        type="button"
        className="wb-status-btn wb-lang"
        title="自动启动已在设置里关闭：点击为当前模块启动代码智能（约 650MB 内存）"
        disabled={requesting}
        aria-busy={requesting}
        onClick={() => startLangNow(activePath)}
      >
        {requesting && <Icon name="spinner" size={16} className="animate-spin" />}
        <span className="wb-lang-text">{requesting ? "正在启动代码智能" : "启动代码智能"}</span>
      </button>
    );
  }
  // 多实例（v2 B8）下状态栏显示的是**焦点实例**：不标出是哪个工程，用户看到
  // 「jdt.ls 就绪」却不知道它属于哪个工程，另个工程的文件没有补全时会以为是坏的。
  const project = v.root
    ? v.root.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() ?? null
    : null;
  const detail = [
    project ? `工程 ${project}` : "",
    v.module ? `模块 ${v.module}` : "",
    v.sourceFiles ? `${v.sourceFiles} 个源文件、${v.jarCount} 个 jar` : "",
    v.message,
  ]
    .filter(Boolean)
    .join(" · ");

  if (v.state === "error") {
    const missing = missingResourceId(v.message) === "jdtls";
    return (
      <button
        type="button"
        className="wb-status-btn wb-lang"
        data-tone="bad"
        title={`${v.message}\n\n${missing ? "点击下载代码智能组件，完成后可重试启动" : "点击重试"}`}
        disabled={requesting}
        aria-busy={requesting}
        onClick={() => missing ? requestResourceDownload("jdtls") : activePath && void restartLang(activePath).catch(e => toast(`重启代码智能失败：${e}`, "error"))}
      >
        {requesting && <Icon name="spinner" size={16} className="animate-spin" />}
        <span className="wb-lang-text">{requesting ? "正在重启代码智能" : missing ? "代码智能缺少组件 · 下载" : "代码智能不可用 · 重试"}</span>
      </button>
    );
  }
  // 忙态先说「在干什么、到哪了」。jdt.ls 的进度原文是英文（"42% Starting Java Language
  // Server"），阶段由后端归纳成中文；没拿到百分比就只说阶段，绝不显示一个停在 0% 的假进度。
  const busy = v.stage
    ? v.progress != null
      ? `代码智能：${v.stage} ${v.progress}%`
      : `代码智能：${v.stage}…`
    : v.progress != null
      ? `代码智能：${v.progress}%`
      : "代码智能：正在建立索引…";
  const text =
    v.state === "starting"
      ? "代码智能：准备中…"
      : v.state === "indexing"
        ? busy
        : v.settled
          ? "jdt.ls 就绪"
          : "代码智能：就绪，错误提示稍后显示…";
  return (
    <Menu portal align="left" width="w-72" trigger={(open, toggle) => <button type="button" className="wb-status-btn wb-lang" aria-label="代码智能状态详情" aria-haspopup="menu" aria-expanded={open} data-tone={v.state === "ready" && v.settled ? "ok" : "busy"} title={detail} onClick={() => { if (!open) loadCache(); toggle(); }}>
      <span className="wb-lang-dot" /><span className="wb-lang-text">{text}</span>
    </button>}>
      {close => <>
        <p className="wb-tree-menu-note">{text}</p>
        <p className="wb-tree-menu-note">{project ? `工程 ${project} · ` : ""}{v.module ? `当前模块：${v.module}` : "尚未建立模块上下文"}</p>
        <p className="wb-tree-menu-note">{activePath && inLangModule(activePath) ? "当前文件在代码智能范围内" : "当前文件不在已启动模块范围内；打开 Java 文件后可建立对应模块索引。"}</p>
        {v.message && <p className="wb-tree-menu-note">{v.message}</p>}
        <MenuItem label="为当前文件重新建立索引" icon="refresh" disabled={requesting || v.state !== "ready" || !activePath?.toLowerCase().endsWith(".java")}
          onClick={() => { close(); if (activePath) void restartLang(activePath).catch(e => toast(`重新建立索引失败：${String(e)}`, "error")); }} />
        {cache && <p className="wb-tree-menu-note">{cache.count > 0 ? `索引缓存 ${cache.count} 份 · 占 ${formatBytes(cache.bytes)}` : "没有索引缓存（下次打开 Java 文件要重建）"}</p>}
        <MenuItem label="清理索引缓存" icon="trash" hint={cache?.busy ? "先停止代码智能" : "切回旧工程会重新索引"} disabled={requesting || !cache || cache.busy || cache.count === 0}
          onClick={() => { close(); void clearCache(); }} />
        {/* 多实例上限 3 个（每个约 700MB）：切过几次工程后旧实例还在跑，而没有这个
            入口时用户既停不掉它们、也清不了缓存（`in_use` 判「任一个活着」）。 */}
        <MenuItem label="停止代码智能（全部工程）" icon="power" hint="释放内存，缓存保留"
          disabled={requesting || v.state === "stopped"}
          onClick={() => { close(); void stopLang().then(() => { toast("已停止代码智能", "success"); loadCache(); }); }} />
      </>}
    </Menu>
  );
}
