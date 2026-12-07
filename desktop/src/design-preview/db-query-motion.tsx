import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Icon } from "../components/ui/icon";
import { usePrefersReducedMotion } from "../hooks/usePrefersReducedMotion";
import { MOTION_SCENES, isQueryActive, useQueryMotionDemo, type MotionScene } from "./query-motion-demo";
import { QueryMotionSurface, type MotionSurface } from "./query-motion-surface";
import type { QueryMotionHost } from "./db-query-motion-host";
import feedbackStyle from "./db-query-motion.css?url";
import "../index.css";
import "../workbench-material.css";
import "./db-query-motion.css";

const params = new URLSearchParams(location.search);
const initialScene = MOTION_SCENES.find(([id]) => id === params.get("scene"))?.[0] ?? "fresh";
type Settings = { appearance: "classic" | "glass"; theme: "light" | "dark"; density: "compact" | "standard" | "comfortable"; reduced: boolean };

function attachSurface(frame: HTMLIFrameElement): MotionSurface | null {
  const doc = frame.contentDocument;
  const bridge = (frame.contentWindow as Window & { queryMotionHost?: QueryMotionHost })?.queryMotionHost;
  const head = doc?.querySelector<HTMLElement>(".dbx-res .dbx-result-head");
  const body = doc?.querySelector<HTMLElement>(".dbx-res .dbx-result-view");
  const split = doc?.querySelector<HTMLElement>(".dbx-runsplit");
  const stop = doc?.querySelector<HTMLElement>(".dbx-stop-slot");
  const nativeFooter = doc?.querySelector<HTMLElement>(".dbx-res .dbx-result-footer");
  if (!doc || !bridge || !head || !body || !split || !stop || !nativeFooter) return null;
  const footer = nativeFooter.querySelector<HTMLElement>(".dbx-result-position") ?? nativeFooter;
  const style = doc.createElement("link"); style.rel = "stylesheet"; style.href = feedbackStyle; doc.head.append(style);
  const status = doc.createElement("span"); status.className = "qmp-inline-host";
  const previousStatus = head.querySelector(".dbx-query-status");
  previousStatus?.setAttribute("aria-hidden", "true");
  head.insertBefore(status, previousStatus);
  const run = doc.createElement("span"); run.className = "qmp-run-host"; split.prepend(run);
  for (const button of split.querySelectorAll(":scope > .dbx-run-action")) button.classList.add("qmp-original-run");
  for (const span of nativeFooter.querySelectorAll(".dbx-rfoot > span")) {
    if (/^[\d,]+\s*ms$/.test(span.textContent?.trim() ?? "")) span.setAttribute("data-qmp-original-cost", "true");
  }
  doc.documentElement.dataset.queryMotionPreview = "true";
  return { doc, bridge, head, body, status, run, stop, footer, previousTime: new Date().toLocaleTimeString("zh-CN", { hour12: false }) };
}

function MotionDesign() {
  const [settings, setSettings] = useState<Settings>({ appearance: params.get("appearance") === "glass" ? "glass" : "classic",
    theme: params.get("theme") === "dark" ? "dark" : "light", density: params.get("density") === "compact" ? "compact" : params.get("density") === "comfortable" ? "comfortable" : "standard", reduced: params.get("motion") === "reduce" });
  const [surface, setSurface] = useState<MotionSurface | null>(null);
  const [details, setDetails] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const attached = useRef<MotionSurface | null>(null);
  const initialUrl = useRef(`/design/db-query-motion-host.html?view=sql&appearance=${settings.appearance}&theme=${settings.theme}&density=${settings.density}`);
  const focusReturn = useRef<HTMLElement | null>(null);
  const systemReduced = usePrefersReducedMotion();
  const reduced = settings.reduced || systemReduced;
  const demo = useQueryMotionDemo(initialScene);
  const active = isQueryActive(demo.run.scene);
  const sceneDescription = MOTION_SCENES.find(([id]) => id === demo.run.scene)?.[2] ?? "已确认停止，保留实际执行结果，不播放成功动画。";
  const connect = useCallback(() => {
    if (!frame.current || attached.current?.doc === frame.current.contentDocument) return;
    const next = attachSurface(frame.current);
    if (next) { attached.current = next; setSurface(next); }
  }, []);
  useEffect(() => {
    const ready = (event: MessageEvent) => {
      if (event.origin === location.origin && event.source === frame.current?.contentWindow && event.data?.type === "ncforge-query-motion-ready") connect();
    };
    window.addEventListener("message", ready);
    return () => window.removeEventListener("message", ready);
  }, [connect]);
  useEffect(() => {
    const syncVisibility = () => {
      for (const root of [document.documentElement, surface?.doc.documentElement]) root?.toggleAttribute("data-qmp-hidden", document.hidden);
    };
    syncVisibility();
    document.addEventListener("visibilitychange", syncVisibility);
    return () => document.removeEventListener("visibilitychange", syncVisibility);
  }, [surface]);
  const toggleDetails = useCallback(() => {
    const focused = surface?.doc.activeElement;
    focusReturn.current = focused && "focus" in focused ? focused as HTMLElement : null;
    setDetails(current => !current);
  }, [surface]);
  const closeDetails = useCallback(() => { setDetails(false); focusReturn.current?.focus(); }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", settings.theme === "dark");
    document.documentElement.dataset.uiStyle = settings.appearance;
    document.documentElement.dataset.uiDensity = settings.density;
    document.documentElement.dataset.qmpReduced = String(reduced);
    if (!surface) return;
    surface.bridge.applyMotionPreference(reduced ? "reduce" : "system");
    surface.bridge.applyTheme(settings.theme);
    surface.bridge.applyAppearance(settings.appearance);
    surface.bridge.applyUiDensity(settings.density);
    surface.doc.documentElement.dataset.qmpReduced = String(reduced);
  }, [settings, reduced, surface]);

  useEffect(() => {
    if (!surface) return;
    const root = surface.doc.documentElement;
    root.dataset.qmpScene = demo.run.scene;
    root.dataset.qmpRetained = String(demo.run.retained);
    root.dataset.qmpReveal = String(!!demo.run.revealResult);
    surface.body.setAttribute("aria-busy", String(active));
    const panes = surface.body.querySelector<HTMLElement>(".dbx-result-panes");
    if (panes) { panes.inert = !demo.run.retained; panes.setAttribute("aria-hidden", String(!demo.run.retained)); }
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && details) closeDetails();
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !event.isComposing) {
        event.preventDefault(); event.stopImmediatePropagation(); if (!active) demo.select(demo.run.retained ? "refresh" : "fresh");
      }
    };
    surface.doc.addEventListener("keydown", handleKey, true); document.addEventListener("keydown", handleKey, true);
    return () => { surface.doc.removeEventListener("keydown", handleKey, true); document.removeEventListener("keydown", handleKey, true); };
  }, [surface, demo, active, details, closeDetails]);

  const choose = (scene: MotionScene) => { demo.select(scene); setDetails(false); };
  const restart = () => choose(demo.run.retained ? "refresh" : "fresh");
  return <main className="qmp-review" data-scene={demo.run.scene} data-ready={!!surface} data-reduced={reduced}>
    <header className="qmp-review-header">
      <div className="qmp-review-title"><Icon name="activity" size={20} /><h1>查询与等待</h1><span>动效交互稿</span><small>真实工作台 · 模拟数据</small></div>
      <div className="qmp-appearance" role="group" aria-label="材质">{(["classic", "glass"] as const).map(value => <button type="button" key={value} aria-pressed={settings.appearance === value} onClick={() => setSettings(s => ({ ...s, appearance: value }))}>{value === "classic" ? "经典" : "柔光玻璃"}</button>)}</div>
      <button type="button" className="qmp-toolbar-button" aria-pressed={settings.theme === "dark"} onClick={() => setSettings(s => ({ ...s, theme: s.theme === "dark" ? "light" : "dark" }))}><Icon name={settings.theme === "dark" ? "moon" : "sun"} size={16} />{settings.theme === "dark" ? "深色" : "浅色"}</button>
      <select aria-label="界面密度" value={settings.density} onChange={e => setSettings(s => ({ ...s, density: e.target.value as Settings["density"] }))}><option value="compact">紧凑</option><option value="standard">标准</option><option value="comfortable">舒适</option></select>
      <label className="qmp-reduce-toggle"><input type="checkbox" checked={reduced} disabled={systemReduced} onChange={e => setSettings(s => ({ ...s, reduced: e.target.checked }))} />减弱动效</label>
    </header>
    <div className="qmp-scenario-bar">
      <nav aria-label="等待状态场景">{MOTION_SCENES.map(([id, label]) => <button type="button" key={id} data-scene={id} aria-pressed={demo.run.scene === id} onClick={() => choose(id)}>{label}</button>)}</nav>
      <div className="qmp-playback"><button type="button" className="qmp-toolbar-button" onClick={demo.play}><Icon name="refresh" size={16} />{demo.playing ? "重新播放" : "播放完整流程"}</button>
        <button type="button" className="qmp-return-button" onClick={active ? demo.complete : restart}>{active ? demo.run.scene === "cancelling" ? "模拟确认停止" : "模拟返回结果" : "再查一次"}<Icon name="arrowRight" size={16} /></button></div>
    </div>
    <section className="qmp-workbench" aria-label="数据库实际布局动效预览">
      <iframe ref={frame} src={initialUrl.current} title="模拟数据库工作台" onLoad={connect} />
      {!surface && <div className="qmp-boot"><Icon name="database" size={24} /><strong>正在载入数据库工作台</strong><span>载入后可切换场景，查询不会连接真实数据库。</span><button type="button" className="qmp-toolbar-button" onClick={() => frame.current?.contentWindow?.location.reload()}>重新载入</button></div>}
      {details && <aside className="qmp-details" aria-label="本次查询详情">
        <div className="qmp-details-head"><h2>本次查询</h2><button type="button" className="qmp-toolbar-button" onClick={closeDetails} aria-label="关闭查询详情"><Icon name="close" size={16} /></button></div>
        <dl><dt>连接</dt><dd>NC 测试库 / NC_TEST</dd><dt>执行来源</dt><dd>SQL 1 · 当前语句</dd><dt>当前状态</dt><dd>{demo.run.scene === "long" ? "等待数据库返回" : demo.run.scene === "cancelling" ? "已请求停止，等待确认" : sceneDescription}</dd></dl>
        <pre>SELECT a.vbillcode, a.dbilldate, …<br />FROM po_arriveorder a<br />WHERE a.dr = 0</pre>
        <p>此处演示状态与控制方式，不推测数据库内部阶段或剩余时间。</p>
        <label className="qmp-reduce-toggle"><input type="checkbox" checked={reduced} disabled={systemReduced} onChange={e => setSettings(s => ({ ...s, reduced: e.target.checked }))} />减弱动效，保留查询状态</label>
        {active && <button type="button" className="qmp-toolbar-button qmp-detail-stop" disabled={demo.run.scene === "cancelling"} onClick={demo.stop}><Icon name="stop" size={16} />{demo.run.scene === "cancelling" ? "等待停止确认" : "停止本次查询"}</button>}
        <small>关闭详情不会停止查询。模拟数据，不连接数据库。</small>
      </aside>}
    </section>
    <footer className="qmp-review-footer"><span>{sceneDescription}</span><span>状态可手动切换 · 数据与时间为演示</span></footer>
    {surface && <QueryMotionSurface surface={surface} run={demo.run} onStop={demo.stop} onRun={restart} onDetails={toggleDetails} />}
  </main>;
}

createRoot(document.getElementById("root")!).render(<MotionDesign />);
