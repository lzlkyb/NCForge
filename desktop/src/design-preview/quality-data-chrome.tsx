import { useEffect, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Icon, type IconName } from '../components/ui/icon';
import { ContextMenu, type ContextMenuItem } from '../components/workspace/ContextMenu';
import { DbContextBar } from '../components/db/DbContextBar';
import { useActiveDbTab, useConnRt } from '../lib/dbStore';
import './quality-data-chrome.css';

// Prototype adapters invoke existing handlers. Production should compose these controls in JSX.
function invoke(target: HTMLElement | null, anchor: HTMLElement) {
  if (!target || target instanceof HTMLButtonElement && target.disabled) return;
  const own = Object.getOwnPropertyDescriptor(target, 'getBoundingClientRect');
  const box = anchor.getBoundingClientRect();
  Object.defineProperty(target, 'getBoundingClientRect', { configurable: true, value: () => box });
  try { flushSync(() => target.click()); } finally {
    if (own) Object.defineProperty(target, 'getBoundingClientRect', own);
    else delete (target as Partial<HTMLElement>).getBoundingClientRect;
  }
}
const find = (root: HTMLElement, selector: string) => root.querySelector<HTMLElement>(selector);
const originalTools = '.dbx-result-tools';
const copySelector = originalTools + ' .dbx-transfer-split>button:first-child';
const exportSelector = originalTools + ' button[aria-label="结果导出"],' + originalTools + ' button[aria-label="导出"]';

function Action({ root, selector, icon, label, title, primary = false, text }: {
  root: HTMLElement; selector: string; icon: IconName; label: string; title?: string; primary?: boolean; text?: string;
}) {
  const target = find(root, selector);
  const disabled = !target || target instanceof HTMLButtonElement && target.disabled;
  return <button type="button" className={`dbx-btn ${primary ? 'pri' : 'ghost'}`} disabled={disabled}
    aria-label={label} title={disabled && target?.title ? target.title : title || target?.title || label}
    aria-pressed={target?.hasAttribute('aria-pressed') ? target.getAttribute('aria-pressed') === 'true' : undefined}
    aria-expanded={target?.hasAttribute('aria-expanded') ? target.getAttribute('aria-expanded') === 'true' : undefined}
    onClick={event => invoke(target, event.currentTarget)}>
    <Icon name={target?.getAttribute('aria-busy') === 'true' ? 'spinner' : icon} size={16}/><span>{text ?? label}</span>
  </button>;
}

function useSurface(id: string | undefined, table: boolean) {
  const [surface, setSurface] = useState<{ root: HTMLElement; stamp: string } | null>(null);
  useEffect(() => {
    let frame = 0;
    const refresh = () => {
      const root = table ? document.getElementById(`dbx-object-${id}-panel`)?.closest<HTMLElement>('.dbx-page')
        : document.querySelector<HTMLElement>('.dbx-console .dbx-res');
      // 正式界面已接入同一方案时，停止旧设计稿的代理工具栏。
      if (!root || root.querySelector('.dbx-object-header,.dbx-result-view-action')) { setSurface(null); return; }
      // Ignore our portals and grid text; only native control state drives the proxy controls.
      const buttons = [...root.querySelectorAll<HTMLElement>('button,summary,details')].filter(node => !node.closest('.quality-data-chrome'));
      const stamp = buttons.map(node => [node.textContent, node.getAttribute('disabled'), node.getAttribute('aria-pressed'), node.getAttribute('aria-selected'), node.getAttribute('open'), node.title].join('|')).join('\n')
        + root.querySelector('.dbx-result-panes')?.getAttribute('data-layout')
        + [...root.querySelectorAll('.dbx-result-keep:not([hidden]) .dbx-rset>.dbx-rtabs')].length;
      setSurface(previous => previous?.root === root && previous.stamp === stamp ? previous : { root, stamp });
    };
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(refresh); };
    refresh();
    const observer = new MutationObserver(schedule);
    observer.observe(document.getElementById('root')!, { childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: ['disabled', 'aria-pressed', 'aria-selected', 'aria-expanded', 'open', 'hidden', 'data-layout', 'title'] });
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [id, table]);
  return surface?.root;
}

function TransferActions({ root, table }: { root: HTMLElement; table: boolean }) {
  const [menu, setMenu] = useState<{ x: number; y: number; anchorTop: number; items: ContextMenuItem[] } | null>(null);
  const format = find(root, copySelector)?.querySelector('.dbx-transfer-format')?.textContent || 'TSV';
  const output = find(root, exportSelector);
  const tableOutput = find(root, '.dbx-obj-actions button[title="导出 INSERT 脚本"]');
  return <>
    <div className="quality-copy-group">
      <Action root={root} selector={copySelector} icon="copy" label="复制结果或选区" text={`复制 ${format}`}/>
      <Action root={root} selector={`${originalTools} button[aria-label="复制为"]`} icon="chevronDown" label="复制格式" text=""/>
    </div>
    {table ? <button type="button" className="dbx-btn ghost" aria-label="导出数据" aria-haspopup="menu" aria-expanded={!!menu}
      onClick={event => {
        const anchor = event.currentTarget, box = anchor.getBoundingClientRect();
        setMenu({ x: box.left, y: box.bottom + 4, anchorTop: box.top - 4, items: [
          { label: '当前结果…', icon: 'download', hint: '已加载数据', disabled: !output, onSelect: () => invoke(output, anchor) },
          { label: '整表 INSERT…', icon: 'database', hint: '独立查询', separator: true,
            disabled: !tableOutput || tableOutput instanceof HTMLButtonElement && tableOutput.disabled, onSelect: () => invoke(tableOutput, anchor) },
        ] });
      }}><Icon name="download" size={16}/><span>导出…</span><Icon name="chevronDown" size={16}/></button>
      : <Action root={root} selector={exportSelector} icon="download" label="导出当前结果" text="导出结果…" title="选择选区、筛选后或已加载数据；重查原 SQL 需在窗口中明确选择"/>}
    {table && <Action root={root} selector='.dbx-table-filter-header>button:last-child[title]' icon="upload" label="导入到此表" text="导入…"/>}
    {menu && <ContextMenu {...menu} onClose={() => setMenu(null)}/>}
  </>;
}

function GridActions({ root, table }: { root: HTMLElement; table: boolean }) {
  return <div className="quality-grid-actions" role="group" aria-label="当前结果操作">
    <Action root={root} selector={`${originalTools} .dbx-filter-trigger`} icon="search" label="筛选已加载行" text="本页筛选" title="仅筛选已加载的数据，不改变数据库查询条件 · Ctrl+F"/>
    <Action root={root} selector={`${originalTools} button[aria-label="显示选项"]`} icon="visibleColumns" label="显示选项" text="列"/>
    {table && <Action root={root} selector={`${originalTools} button[aria-label="新增行"]`} icon="plus" label="新增行" text=""/>}
    {!table && find(root, `${originalTools} button[title^="新增一行空白草稿"]`) && <Action root={root} selector={`${originalTools} button[title^="新增一行空白草稿"]`} icon="plus" label="新增行" text=""/>}
    {!table && find(root, `${originalTools} .dbx-edit-status-action`) && <Action root={root} selector={`${originalTools} .dbx-edit-status-action`} icon="lock" label="结果编辑状态" text={find(root, `${originalTools} .dbx-edit-status-action`)?.textContent || '只读'}/>}
    <span className="quality-action-rule"/>
    <TransferActions root={root} table={table}/>
    <Action root={root} selector={`${originalTools} button[aria-label="单元格详情"]`} icon="cellInspect" label="单元格详情" text=""/>
    <MoreGridActions root={root}/>
  </div>;
}

function MoreGridActions({ root }: { root: HTMLElement }) {
  const [menu, setMenu] = useState<{ x: number; y: number; anchorTop: number; items: ContextMenuItem[] } | null>(null);
  return <>
    <button type="button" className="dbx-btn ghost" aria-label="更多结果操作" aria-haspopup="menu" aria-expanded={!!menu} onClick={event => {
      const anchor = event.currentTarget, box = anchor.getBoundingClientRect();
      const buttons = [...root.querySelectorAll<HTMLButtonElement>(`${originalTools} .dbx-result-secondary-actions button,${originalTools}>button.dbx-lk,${originalTools}>button[aria-label="关联记录"]`)]
        .filter(button => !button.classList.contains('dbx-edit-status-action'));
      const requery = [...root.querySelectorAll<HTMLButtonElement>(`${originalTools}>button`)].find(button => button.textContent === '数据库重查');
      if (requery) buttons.unshift(requery);
      const baseline = root.querySelector<HTMLButtonElement>(`${originalTools}>.dbx-compare-baseline`);
      if (baseline) buttons.push(baseline);
      setMenu({ x: box.left, y: box.bottom + 4, anchorTop: box.top - 4, items: buttons.map(button => ({
        label: button.getAttribute('aria-label') || button.textContent?.trim() || button.title, hint: button.disabled ? '当前不可用' : undefined,
        disabled: button.disabled, onSelect: () => invoke(button, anchor),
      })) });
    }}><Icon name="more" size={16}/></button>
    {menu && <ContextMenu {...menu} onClose={() => setMenu(null)}/>}
  </>;
}

function TableChrome({ root, connId, table }: { root: HTMLElement; connId: string; table: string }) {
  const rt = useConnRt(connId);
  const tabs = [...root.querySelectorAll<HTMLButtonElement>('.dbx-subtabs>.t')];
  const originalTitle = find(root, '.dbx-subtabs>.title');
  useEffect(() => { root.classList.add('quality-table-active'); return () => root.classList.remove('quality-table-active'); }, [root]);
  return <div className="quality-data-chrome quality-table-chrome">
    <div className="quality-object-line">
      <strong className="quality-object-name" title={originalTitle?.textContent || table}><Icon name="table" size={16}/><span>{originalTitle?.querySelector('.dbx-mono')?.textContent || table.toLowerCase()}</span></strong>
      <div className="quality-object-tabs" role="tablist" aria-label="表对象视图">{tabs.map((button, index) => <button type="button" role="tab" key={button.id}
        aria-selected={button.getAttribute('aria-selected') === 'true'} aria-controls={button.getAttribute('aria-controls') || undefined}
        tabIndex={button.getAttribute('aria-selected') === 'true' ? 0 : -1}
        onKeyDown={event => {
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length : -1;
          if (next < 0) return; event.preventDefault(); invoke(tabs[next], event.currentTarget);
          requestAnimationFrame(() => tabs[next]?.focus());
        }} onClick={event => invoke(button, event.currentTarget)}>{button.textContent}</button>)}</div>
      <DbContextBar compact connId={connId} transactionMode={rt.tx ? rt.tx.autoCommit ? '自动提交' : '手动提交' : undefined}
        sessionControl={<span title={`共享会话 · ${rt.tx ? rt.tx.autoCommit ? '自动提交' : '手动提交' : '状态待确认'}`}>共享 · {rt.tx ? rt.tx.autoCommit ? '自动' : '手动' : '待确认'}</span>}/>
      <Action root={root} selector='.dbx-obj-actions button[aria-label="更多表操作"]' icon="more" label="更多表操作" text=""/>
    </div>
    <div className="quality-command-line" role="toolbar" aria-label="表数据工具栏">
      <div className="quality-query-actions" role="group" aria-label="数据库查询">
        <Action root={root} selector='.dbx-table-filter-header>button.pri' icon="play" label="查询整表" primary/>
        <Action root={root} selector='.dbx-table-filter-header>button[aria-expanded]' icon="sliders" label="整表条件" title="设置数据库 WHERE 与排序条件，点击查询后生效"/>
        {find(root, '.dbx-table-filter-header>button[aria-pressed]') && <Action root={root} selector='.dbx-table-filter-header>button[aria-pressed]' icon="filter" label="未删除"/>}
      </div>
      <GridActions root={root} table/>
    </div>
  </div>;
}

function ResultChrome({ root }: { root: HTMLElement }) {
  const head = root.querySelector<HTMLElement>(':scope>.dbx-result-head');
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  useEffect(() => { root.classList.add('quality-results-active'); return () => root.classList.remove('quality-results-active'); }, [root]);
  if (!head) return null;
  const grid = root.querySelector<HTMLElement>('.dbx-result-keep:not([hidden]) .dbx-result-set-view:not([hidden]) .dbx-result-table') || root;
  return createPortal(<div className="quality-data-chrome quality-result-chrome">
    <GridActions root={grid} table={false}/>
    <button type="button" className="dbx-btn ghost" aria-label="结果视图设置" aria-haspopup="menu" aria-expanded={!!menu} onClick={event => {
      const anchor = event.currentTarget, box = anchor.getBoundingClientRect();
      const controls = [...head.querySelectorAll<HTMLButtonElement>(':scope>button,.dbx-result-layout button')];
      setMenu({ x: box.left, y: box.bottom + 4, items: controls.map(button => ({ label: button.getAttribute('aria-label') || button.title,
        disabled: button.disabled, checked: button.hasAttribute('aria-pressed') ? button.getAttribute('aria-pressed') === 'true' : undefined, onSelect: () => invoke(button, anchor) })) });
    }}><Icon name="panel" size={16}/><Icon name="chevronDown" size={16}/></button>
    {menu && <ContextMenu {...menu} onClose={() => setMenu(null)}/>}
  </div>, head);
}

export function CompactDataWorkbench() {
  const tab = useActiveDbTab();
  const table = tab?.kind === 'table';
  const root = useSurface(tab?.id, table);
  if (!root || !tab) return null;
  if (table && tab.sub === 'data' && root.querySelector('.dbx-result-table'))
    return createPortal(<TableChrome root={root} connId={tab.connId} table={tab.table}/>, root);
  // Each pane needs its own controls in dual / implicit-result-set views. Preserve those native toolbars.
  const merged = tab.kind === 'sql' && root.querySelector('.dbx-result-panes[data-layout="tabs"]')
    && root.querySelector('.dbx-result-keep:not([hidden]) .dbx-result-table')
    && !root.querySelector('.dbx-result-keep:not([hidden]) .dbx-rset>.dbx-rtabs');
  return merged ? <ResultChrome root={root}/> : null;
}
