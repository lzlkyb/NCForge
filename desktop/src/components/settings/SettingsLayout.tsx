import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { DockRegion } from "../workspace/WorkbenchDock";
import { Icon, type IconName } from "../ui/icon";
import { Button } from "../ui/button";
import { clearSettingsRequest, useSettingsRequest } from "../../lib/settingsJump";
import { revealSetting, searchSettings } from "../../lib/settingsSearch";
import { useSettingsIndex } from "../../hooks/useSettingsIndex";
import { BP_SM } from "../../lib/layoutBreakpoints";
import { setSideOpen } from "../../lib/layoutStore";
import { useViewActive } from "../../lib/viewActivity";
import "../../settings-center.css";

export interface SettingsSection {
  label: string;
  icon?: IconName;
  content: ReactNode | ((active: boolean) => ReactNode);
  keywords?: string[];
  group?: string;
  description?: string;
  scope?: string;
  /** 旧入口仍可以使用原分类名称。 */
  aliases?: string[];
}

export function SettingsLayout({ sections }: { sections: SettingsSection[] }) {
  const active = useViewActive();
  const [selected, setSelected] = useState(sections[0]?.label);
  const [query, setQuery] = useState("");
  const [flash, setFlash] = useState<{ section: string; id?: string; nonce: number; highlight?: boolean } | null>(null);
  const pages = useRef<HTMLDivElement>(null);
  const index = useSettingsIndex(pages);
  const body = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const menu = useRef<HTMLDivElement | null>(null);
  const wheel = useRef({ delta: 0, at: 0 });
  const positions = useRef(new Map<string, number>());
  const lastSearch = useRef({ query: "", scroll: 0 });
  const seen = useRef(0);
  const resolved = useRef(0);
  const jump = useSettingsRequest();
  if (jump && jump.nonce !== seen.current) {
    seen.current = jump.nonce;
    const id = jump.itemId ?? (jump.binding ? `binding-${jump.binding}` : undefined);
    // A field can move between pages; its stable id remains the authoritative destination.
    const actual = id ? index.find(item => item.id === id)?.section : undefined;
    const section = sections.find((s) => s.label === (actual ?? jump.section) || s.aliases?.includes(jump.section));
    if (section) {
      setSelected(section.label);
      setQuery("");
      lastSearch.current = { query: "", scroll: 0 };
      setFlash({ section: section.label, id, nonce: jump.nonce });
    }
  }

  const searching = Boolean(query.trim());
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = searching ? lastSearch.current.scroll : positions.current.get(selected) ?? 0;
  }, [selected, searching]);

  useLayoutEffect(() => {
    if (!flash || !pages.current || searching) return;
    if (flash.id) {
      const row = [...pages.current.querySelectorAll<HTMLElement>("[data-settings-item][id]")].find(item => item.id === flash.id);
      const actual = index.find(item => item.id === flash.id)?.section ?? row?.closest<HTMLElement>("[data-settings-section]")?.dataset.settingsSection;
      if (actual && actual !== flash.section) {
        setSelected(actual);
        setFlash({ ...flash, section: actual });
        return;
      }
      const target = resolved.current === flash.nonce ? row : revealSetting(pages.current, flash.id);
      if (!target) return;
      resolved.current = flash.nonce;
      target?.classList.add("wb-settings-flash");
      return () => target?.classList.remove("wb-settings-flash");
    }
    if (resolved.current === flash.nonce) return;
    resolved.current = flash.nonce;
    pages.current.querySelector<HTMLElement>(":scope > section:not([hidden]) h1")?.focus({ preventScroll: true });
  }, [flash, searching, index]);

  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => { setFlash(null); clearSettingsRequest(); }, 2000);
    return () => clearTimeout(timer);
  }, [flash]);
  useEffect(() => () => clearSettingsRequest(), []);

  const navigate = (section: string, id?: string, keepSidebar = false) => {
    if (searching) lastSearch.current = { query, scroll: body.current?.scrollTop ?? 0 };
    if (!searching && body.current) positions.current.set(selected, body.current.scrollTop);
    setSelected(section);
    setQuery("");
    const narrow = !keepSidebar && window.matchMedia?.(`(max-width: ${BP_SM}px)`).matches;
    // 抽屉退出后不能把焦点留在隐藏分类上；沿用定位逻辑将焦点移到正文。
    const next = id || narrow ? { section, id, nonce: Date.now(), highlight: Boolean(id) } : null;
    // 置空 flash 会取消清理定时器，残留跳转请求必须在这里清掉，否则键位页会按旧请求重新武装采集。
    if (!next) clearSettingsRequest();
    setFlash(next);
    if (narrow) setSideOpen(false);
  };
  const navigation = useRef({ navigate, selected });
  navigation.current = { navigate, selected };
  // 侧栏是常驻节点，挂一次就够；用 ref 而不是 callback-ref + state，省掉一轮渲染和一条依赖。
  useEffect(() => {
    const element = menu.current;
    if (!element) return;
    const switchCategory = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      // 🔴 侧栏自己装不下时（`.wb-settings-menu` 是 overflow:auto），**先让它滚**，
      // 滚到边界才切分类。以前无条件 preventDefault，分类一多就永远在切分类、
      // 侧栏自身滚不动，用户看不到下面的分类。
      if (element.scrollHeight > element.clientHeight + 1) {
        const atEdge = event.deltaY > 0
          ? element.scrollTop + element.clientHeight >= element.scrollHeight - 1
          : element.scrollTop <= 0;
        if (!atEdge) return;
      }
      // Precision touchpads emit small deltas; combine them into a single category step.
      const step = wheel.current;
      const delta = event.deltaY * (event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? 80 : 1);
      if (event.timeStamp - step.at > 180 || Math.sign(delta) !== Math.sign(step.delta)) step.delta = 0;
      step.at = event.timeStamp;
      step.delta += delta;
      if (Math.abs(step.delta) < 40) return;
      const direction = Math.sign(step.delta);
      step.delta = 0;
      const buttons = [...element.querySelectorAll<HTMLButtonElement>("nav button")];
      const current = buttons.findIndex(button => button.value === navigation.current.selected);
      const next = buttons[current + direction];
      // 首/末分类之外没有目标：**不吞事件**，否则滚轮在这里彻底没反应。
      if (!next) return;
      event.preventDefault();
      navigation.current.navigate(next.value, undefined, true);
      next.scrollIntoView?.({ block: "nearest" });
    };
    element.addEventListener("wheel", switchCategory, { passive: false });
    return () => element.removeEventListener("wheel", switchCategory);
  }, []);
  const hits = searchSettings(index, query);
  const groups = [...new Set(sections.map((s) => s.group ?? "设置"))];
  const clearSearch = () => { lastSearch.current = { query: "", scroll: 0 }; setQuery(""); search.current?.focus(); };
  return <div className="wb-settings-layout">
    <DockRegion region="sidebar">
      <div className="wb-settings-menu" ref={menu}>
        <nav className="wb-settings-nav" aria-label="设置分类">
          {groups.map((group) => <div className="wb-settings-nav-group" key={group}>
            <div className="wb-settings-nav-heading">{group}</div>
            {sections.filter((s) => (s.group ?? "设置") === group).map((section) => <button key={section.label} type="button" value={section.label}
              aria-current={!searching && selected === section.label ? "page" : undefined} onClick={() => navigate(section.label)}>
              {section.icon && <Icon name={section.icon} size={16} className="shrink-0" aria-hidden="true" />}
              <span>{section.label}</span>
            </button>)}
          </div>)}
        </nav>
      </div>
    </DockRegion>
    <div className="wb-settings-content">
      <div className="wb-settings-commandbar">
        <Button variant="outline" size="sm" onClick={() => setSideOpen(true)}><Icon name="settings" size={16} />分类</Button>
        <div className="wb-settings-search" data-focus-container>
          <Icon name="search" size={16} aria-hidden="true" />
          <input ref={search} value={query} onChange={(e) => {
            if (!searching && body.current) positions.current.set(selected, body.current.scrollTop);
            setQuery(e.target.value);
            lastSearch.current = { query: "", scroll: 0 };
          }} placeholder="搜索设置项…" aria-label="搜索设置" spellCheck={false}
            onKeyDown={(e) => {
              if (e.key === "Escape" && query) { e.preventDefault(); e.stopPropagation(); clearSearch(); }
              if (e.key === "Enter" && hits[0]) { e.preventDefault(); navigate(hits[0].section, hits[0].id ?? undefined); }
            }} />
          {query && <button type="button" className="wb-settings-clear" aria-label="清除搜索" onClick={clearSearch}><Icon name="close" size={16} aria-hidden="true" /></button>}
        </div>
        {!searching && lastSearch.current.query && <Button variant="ghost" size="sm" onClick={() => { setQuery(lastSearch.current.query); search.current?.focus(); }}>返回搜索结果</Button>}
        <span className="settings-save-note">开关自动保存 · 输入确认保存</span>
      </div>
    <div ref={body} className="wb-settings-body" onScroll={() => {
      if (!searching && body.current) positions.current.set(selected, body.current.scrollTop);
    }}>
      {searching && <section className="wb-settings-results" aria-label="设置搜索结果">
        <header className="wb-settings-page-header"><h1>搜索结果</h1><p role="status">找到 {hits.length} 项与「{query.trim()}」相关的设置</p></header>
        {hits.length ? <div className="wb-settings-result-list">{hits.map((hit) => <button type="button" className="wb-settings-result" key={`${hit.section}:${hit.id}`} onClick={() => navigate(hit.section, hit.id ?? undefined)}>
          <span className="wb-settings-result-main"><strong>{hit.label}</strong><span>{hit.description}</span><small>{[hit.group, hit.section].filter(Boolean).join(" / ")}</small></span>
          <span className="wb-settings-result-value" title={hit.value}>{hit.value || "查看设置"}</span><Icon name="chevronRight" size={16} aria-hidden="true" />
        </button>)}</div> : <div className="wb-settings-empty"><Icon name="search" size={24} aria-hidden="true" /><p>没有找到相关设置，试试「字体」「密度」或「内存」</p><button type="button" onClick={clearSearch}>清除搜索</button></div>}
      </section>}
      <div ref={pages} className="wb-settings-pages">
        {sections.map((section) => <section key={section.label} data-settings-section={section.label} data-settings-group={section.group} data-settings-description={section.description} data-settings-keywords={section.keywords?.join(" ")}
          hidden={searching || selected !== section.label} className={flash?.section === section.label && !flash.id && flash.highlight !== false ? "wb-settings-flash" : undefined}>
          <header className="wb-settings-page-header"><div className="settings-page-title"><h1 tabIndex={-1}>{section.label}</h1>{section.scope && <span className="settings-scope">{section.scope}</span>}</div>{section.description && <p>{section.description}</p>}</header>
          <div className="wb-settings-section-content">{typeof section.content === "function"
            ? section.content(active && !searching && selected === section.label) : section.content}</div>
        </section>)}
      </div>
    </div>
    </div>
  </div>;
}
