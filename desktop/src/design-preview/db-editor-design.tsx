// Design-only surface. The fixture supplies the real application shell and mock IPC.
import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Icon, type IconName } from '../components/ui/icon';
import type * as Monaco from 'monaco-editor';
import './db-editor-design.css';

type Cell = { row: number; col: number };
type Change = Cell & { before: string; after: string };
type Screen = 'sql' | 'review' | 'text' | 'paste' | 'transaction';
const initialScreen = (new URLSearchParams(location.search).get('screen') || 'sql') as Screen;
const seedSql = [
  'SELECT a.vbillcode, a.dbilldate, o.name AS org_name,',
  '       s.name AS supplier_name, b.nnum, b.nmoney, a.bill_status',
  'FROM po_arriveorder a',
  'JOIN po_arriveorder_b b ON b.pk_arriveorder = a.pk_arriveorder',
  'LEFT JOIN org_orgs o ON o.pk_org = a.pk_org',
  'LEFT JOIN bd_supplier s ON s.pk_supplier = a.pk_supplier',
  "WHERE a.dr = 0 AND a.dbilldate >= '2026-11-01'",
  'ORDER BY a.dbilldate DESC;',
].join('\n');
const fields = [
  ['VBILLCODE', '到货单号', 'VARCHAR2'], ['DBILLDATE', '到货日期', 'DATE'],
  ['ORG_NAME', '采购组织', 'VARCHAR2'], ['SUPPLIER_NAME', '供应商', 'VARCHAR2'],
  ['NNUM', '到货数量', 'NUMBER'], ['NMONEY', '含税金额', 'NUMBER'],
  ['BILL_STATUS', '单据状态', 'VARCHAR2'], ['DR', '删除标记', 'NUMBER'],
];
const baseRows = Array.from({ length: 28 }, (_, i) => [
  'DH2611' + String(1085 - i).padStart(4, '0'), '2026-11-' + String(28 - Math.floor(i / 2)).padStart(2, '0'),
  ['华东采购中心', '华南采购中心', '苏州制造基地', '杭州事业部'][i % 4],
  ['苏州恒远精密', '杭州澄明电子', '宁波辰越工业', '上海嘉实材料', '无锡新源机电'][i % 5],
  String([48, 120, 36, 240, 16, 92, 75, 64][i % 8]),
  (15340 + (i * 4349) % 46251 + (i % 3) * 0.25).toFixed(2),
  ['已审核', '已审核', '待审核', '已审核', '已收货'][i % 5], '0',
]);
const seedChanges: Change[] = [
  { row: 0, col: 2, before: baseRows[0][2], after: '华东采购中心（总部）' },
  { row: 1, col: 4, before: '120', after: '128' },
  { row: 1, col: 5, before: '19689.25', after: '21001.87' },
];
function Button({ icon, children, primary, quiet, className = '', ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { icon?: IconName; primary?: boolean; quiet?: boolean }) {
  return <button type="button" className={['ed-btn', primary ? 'is-primary' : '', quiet ? 'is-quiet' : '', className].join(' ')} {...rest}>{icon && <Icon name={icon} />}{children}</button>;
}
function IconButton({ icon, label, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { icon: IconName; label: string }) {
  return <Button icon={icon} quiet className="ed-icon" aria-label={label} title={label} {...rest} />;
}
function CodeEditor({ onScope, onRun, onReady }: { onScope: (text: string) => void; onRun: () => void; onReady: (editor: Monaco.editor.IStandaloneCodeEditor) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const runRef = useRef(onRun); runRef.current = onRun;
  const readyRef = useRef(onReady); readyRef.current = onReady;
  const scopeRef = useRef(onScope); scopeRef.current = onScope;
  useEffect(() => {
    const model = monaco.editor.createModel(seedSql, 'ncforge-sql-plsql');
    const editor = monaco.editor.create(host.current!, {
      model, theme: 'nc-forge', automaticLayout: true, fontSize: 13, lineHeight: 23,
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font-mono'),
      minimap: { enabled: false }, padding: { top: 14, bottom: 12 },
      scrollBeyondLastLine: false, renderLineHighlight: 'all', lineNumbersMinChars: 3,
      overviewRulerLanes: 0, folding: true, glyphMargin: false,
      scrollbar: { verticalScrollbarSize: 9, horizontalScrollbarSize: 9 },
    });
    readyRef.current(editor);
    const listener = editor.onDidChangeCursorSelection(e => {
      scopeRef.current(!e.selection.isEmpty() ? '已选第 ' + e.selection.startLineNumber + '–' + e.selection.endLineNumber + ' 行' : '第 1–' + model.getLineCount() + ' 行 · 1 条语句');
    });
    editor.addAction({ id: 'design-run', label: '执行当前语句', keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter], run: () => runRef.current() });
    editor.addAction({ id: 'design-script', label: '执行整个脚本', keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.KeyX], run: () => runRef.current() });
    return () => { listener.dispose(); editor.dispose(); model.dispose(); };
  }, []);
  return <div className="ed-code" ref={host} aria-label="SQL 编辑器" />;
}

function Design() {
  const [mode, setMode] = useState<'sql' | 'table'>(initialScreen === 'sql' ? 'sql' : 'table');
  const [screen, setScreen] = useState<Screen>(initialScreen);
  const [changes, setChanges] = useState<Change[]>(['review','text'].includes(initialScreen) ? seedChanges : []);
  const [saved, setSaved] = useState<Change[]>(initialScreen === 'transaction' ? seedChanges : []);
  const [committed, setCommitted] = useState<Change[]>([]);
  const [review, setReview] = useState(initialScreen === 'review');
  const [reviewTab, setReviewTab] = useState<'diff' | 'sql'>('diff');
  const [reviewRow, setReviewRow] = useState<number | null>(null);
  const [detail, setDetail] = useState(initialScreen === 'text');
  const [detailCell, setDetailCell] = useState<Cell>({ row: 0, col: 2 });
  const [detailText, setDetailText] = useState('华东采购中心（总部）');
  const [editingDetail, setEditingDetail] = useState(initialScreen === 'text');
  const [paste, setPaste] = useState(initialScreen === 'paste');
  const [history, setHistory] = useState(false);
  const [help, setHelp] = useState(false);
  const [active, setActive] = useState<Cell>({ row: 0, col: 2 });
  const [editing, setEditing] = useState<Cell | null>(null);
  const [input, setInput] = useState('');
  const [layout, setLayout] = useState<'editor' | 'split' | 'results'>('split');
  const [scope, setScope] = useState('第 1–8 行 · 1 条语句');
  const [running, setRunning] = useState(false);
  const [output, setOutput] = useState(false);
  const [status, setStatus] = useState('已加载 28 行');
  const [filterOpen, setFilterOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [txDetail, setTxDetail] = useState(true);
  const [splitHeight, setSplitHeight] = useState(266);
  const [menu, setMenu] = useState(false);
  const [confirm, setConfirm] = useState<'discard' | 'commit' | 'rollback' | null>(null);
  const editor = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const runTimer = useRef<ReturnType<typeof setTimeout>>();
  const rowCount = new Set(changes.map(c => c.row)).size;
  const pendingRows = [...new Set(changes.map(c => c.row))];
  const valueAt = (row: number, col: number) => changes.find(c => c.row === row && c.col === col)?.after ?? [...saved, ...committed].find(c => c.row === row && c.col === col)?.after ?? baseRows[row][col];
  function change(cell: Cell, after: string) {
    const before = [...saved, ...committed].find(c => c.row === cell.row && c.col === cell.col)?.after ?? baseRows[cell.row][cell.col];
    setChanges(prev => [...prev.filter(c => c.row !== cell.row || c.col !== cell.col), ...(before === after ? [] : [{ ...cell, before, after }])]);
  }
  function showCell(cell: Cell, readOnly = false) {
    setActive(cell); setDetailCell(cell); setDetailText(valueAt(cell.row, cell.col)); setEditingDetail(!readOnly && mode === 'table' && cell.col !== 0);
    setDetail(true); setReview(false); setHistory(false);
  }
  function applyInput() { if (editing) { change(editing, input); setEditing(null); } }
  function startEdit(cell: Cell, replacement?: string) {
    setActive(cell);
    if (mode === 'sql' || cell.col === 0) { showCell(cell, true); return; }
    setInput(replacement ?? valueAt(cell.row, cell.col)); setEditing(cell);
  }
  function run() {
    if (running) { clearTimeout(runTimer.current); setRunning(false); setStatus('查询已取消'); return; }
    setRunning(true); setStatus('正在执行…');
    runTimer.current = setTimeout(() => { setRunning(false); setStatus('已加载 28 行'); }, 650);
  }
  function chooseMode(next: 'sql' | 'table') {
    setMode(next); setDetail(false); setReview(false); setPaste(false); setHistory(false); setEditing(null);
    document.getElementById(next === 'sql' ? 'dbx-tab-review-sql' : 'dbx-tab-review-table')?.click();
  }
  function chooseScreen(next: Screen) {
    chooseMode(next === 'sql' ? 'sql' : 'table');
    setScreen(next); setReview(next === 'review'); setDetail(next === 'text');
    setPaste(next === 'paste'); setTxDetail(true); setReviewRow(null);
    setChanges(next === 'review' || next === 'text' ? seedChanges : []);
    setSaved(next === 'transaction' ? seedChanges : []);
    setCommitted([]);
    setDetailText('华东采购中心（总部）'); setEditingDetail(next === 'text');
    setActive({ row: 0, col: next === 'paste' ? 0 : 2 }); setDetailCell({row:0,col:2}); setReviewTab('diff'); setStatus('已加载 28 行');
    const url = new URL(location.href); url.searchParams.set('screen', next); window.history.replaceState({}, '', url);
  }
  function openReview() { applyInput(); if(detail&&editingDetail)change(detailCell,detailText); setReview(true); setDetail(false); setHistory(false); setReviewRow(null); }
  useEffect(() => {
    const listener = (e: Event) => {
      const tab = (e.target as HTMLElement).closest('[role="tab"]');
      if (tab?.id === 'dbx-tab-review-sql') { setMode('sql'); setDetail(false); setReview(false); }
      if (tab?.id === 'dbx-tab-review-table') { setMode('table'); setDetail(false); }
    };
    const tabs = document.querySelector('.wb-doc-tabs'); tabs?.addEventListener('click', listener);
    return () => { tabs?.removeEventListener('click', listener); clearTimeout(runTimer.current); };
  }, []);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault(); e.stopImmediatePropagation();
        if (mode === 'table') openReview();
      }
      if (e.key === 'Escape') {
        e.preventDefault(); e.stopImmediatePropagation();
        if (confirm) setConfirm(null); else if (menu) setMenu(false); else if (paste) setPaste(false);
        else if (editing) setEditing(null); else if (detail) setDetail(false); else if (review) setReview(false);
        else if (history) setHistory(false); else setHelp(false);
      }
    };
    window.addEventListener('keydown', handler, true); return () => window.removeEventListener('keydown', handler, true);
  });
  const visibleRows = baseRows.map((_, i) => i).filter(i => !filter || baseRows[i].join(' ').toLowerCase().includes(filter.toLowerCase()));
  function renderGrid() {
    return <div className="ed-table-scroll" ref={gridRef} tabIndex={0} role="region" aria-label="查询结果，可用方向键选择单元格" onPaste={e => { e.preventDefault(); if (mode === 'table') setPaste(true); }} onKeyDown={e => {
      if (e.target instanceof HTMLInputElement || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'F4') { e.preventDefault(); showCell(active, true); }
      else if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); showCell(active); }
      else if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); startEdit(active); }
      else if (e.key.startsWith('Arrow')) {
        e.preventDefault(); const next = { row: Math.max(0, Math.min(27, active.row + (e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0))), col: Math.max(0, Math.min(mode === 'sql' ? 6 : 7, active.col + (e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0))) }; setActive(next);
        document.querySelector('[data-ed-cell="' + next.row + '-' + next.col + '"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      } else if (e.key.length === 1 && !e.nativeEvent.isComposing && mode === 'table') { e.preventDefault(); startEdit(active, e.key); }
    }}>
      <table className="ed-data"><colgroup><col className="ed-rownum" />{fields.slice(0, mode === 'sql' ? 7 : 8).map((f, i) => <col key={f[0]} className={'ed-col-' + i} />)}</colgroup>
        <thead><tr><th aria-label="行号">#</th>{fields.slice(0, mode === 'sql' ? 7 : 8).map((f, c) => <th key={f[0]} className={[4,5,7].includes(c) ? 'is-number' : ''}><span>{f[1]}{c === 0 && <em>PK</em>}</span><small>{f[0]}</small></th>)}</tr></thead>
        <tbody>{visibleRows.map(r => <tr key={r} data-modified={changes.some(c => c.row === r) || undefined}><th scope="row">{r + 1}</th>{fields.slice(0, mode === 'sql' ? 7 : 8).map((_, c) => {
          const modified = changes.some(x => x.row === r && x.col === c); const selected = active.row === r && active.col === c;
          return <td key={c} data-ed-cell={r + '-' + c} data-active={selected || undefined} data-changed={modified || undefined} className={([4,5,7].includes(c) ? 'is-number ' : '') + (c === 0 ? 'is-key' : '')} onClick={() => { setActive({ row:r, col:c }); gridRef.current?.focus({preventScroll:true}); }} onDoubleClick={() => startEdit({row:r,col:c})} title={modified ? '原值：' + baseRows[r][c] : undefined}>
            {editing?.row === r && editing.col === c ? <input autoFocus value={input} aria-label={'编辑第 ' + (r + 1) + ' 行 ' + fields[c][0]} onChange={e => setInput(e.target.value)} onBlur={applyInput} onKeyDown={e => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); applyInput(); setActive({row:Math.min(27,r+(e.key==='Enter'?1:0)),col:Math.max(1,Math.min(7,c+(e.key==='Tab'?(e.shiftKey?-1:1):0)))}); gridRef.current?.focus({preventScroll:true}); }
            }} /> : <span>{valueAt(r, c)}</span>}
          </td>;
        })}</tr>)}</tbody>
      </table>
      {visibleRows.length === 0 && <div className="ed-empty">没有匹配的数据<Button quiet onClick={() => setFilter('')}>清除筛选</Button></div>}
    </div>;
  }
  function renderFilter() { return filterOpen && <label className="ed-filter"><Icon name="search" /><input autoFocus placeholder="筛选已加载的 28 行…" value={filter} onChange={e=>setFilter(e.target.value)} /><IconButton icon="close" label="关闭筛选" onClick={()=>{setFilterOpen(false);setFilter('');}} /></label>; }
  function renderStatus() { return <div className="ed-grid-status"><strong>{status}</strong><span>42 ms</span><span className="ed-connected">完整结果</span><span className="ed-spacer" /><span>第 {active.row+1} 行 · {fields[active.col][0]}</span></div>; }
  function renderReview() {
    return <section className="ed-review" aria-label="变更复核">
      <header className="ed-panel-title"><Icon name="edit" /><strong>变更复核</strong><span className="ed-muted">{rowCount} 行 · {changes.length} 个字段</span><span className="ed-spacer" /><span className="ed-local">仅本地草稿</span><IconButton icon="close" label="收起复核，保留草稿" onClick={() => setReview(false)} /></header>
      <div className="ed-review-context"><Icon name="database" /><strong>NC 测试库</strong><span className="ed-env">测试</span><span className="ed-mono">NC_TEST.PO_ARRIVEORDER</span><span className="ed-spacer" /><span>共享会话 · 手动提交</span></div>
      <div className="ed-review-body"><nav className="ed-review-nav" aria-label="待写回的行"><Button quiet className={reviewRow === null ? 'is-current' : ''} onClick={() => setReviewRow(null)}>全部变更 <b>{rowCount}</b></Button>{pendingRows.map(r => <Button key={r} quiet className={reviewRow === r ? 'is-current' : ''} onClick={() => { setReviewRow(r); setActive({row:r,col:changes.find(c=>c.row===r)!.col}); }}><span className="ed-change-dot" /><span>第 {r + 1} 行<small>{baseRows[r][0]}</small></span><b>{changes.filter(c=>c.row===r).length}</b></Button>)}</nav>
        <div className="ed-diff-area"><div className="ed-review-tabs"><button aria-pressed={reviewTab === 'diff'} onClick={() => setReviewTab('diff')}>字段变化</button><button aria-pressed={reviewTab === 'sql'} onClick={() => setReviewTab('sql')}>SQL 预览</button><span className="ed-spacer" /><span className="ed-muted">按主键定位 · 校验原值</span></div>
          {reviewTab === 'diff' ? <table className="ed-diff"><thead><tr><th>行 / 字段</th><th>原值</th><th /><th>新值</th><th /></tr></thead><tbody>{changes.filter(c=>reviewRow===null||c.row===reviewRow).map(c=><tr key={c.row + '-' + c.col}><td><span>第 {c.row+1} 行 · {fields[c.col][1]}</span><small>{fields[c.col][0]}</small></td><td className="ed-old">{c.before}</td><td><Icon name="arrowRight" /></td><td className="ed-new">{c.after}</td><td><button className="ed-link" onClick={()=>{setReview(false);setActive(c);setTimeout(()=>{document.querySelector('[data-ed-cell="' + c.row + '-' + c.col + '"]')?.scrollIntoView({block:'nearest'});gridRef.current?.focus();},0);}}>定位</button></td></tr>)}</tbody></table>
          : <pre className="ed-sql-preview">{pendingRows.filter(r=>reviewRow===null||r===reviewRow).map(r=>'UPDATE NC_TEST.PO_ARRIVEORDER\n   SET ' + changes.filter(c=>c.row===r).map(c=>fields[c.col][0] + " = '" + c.after.replace(/'/g, "''") + "'").join(',\n       ') + "\n WHERE VBILLCODE = '" + baseRows[r][0] + "'\n   AND " + changes.filter(c=>c.row===r).map(c=>fields[c.col][0] + " = '" + c.before.replace(/'/g, "''") + "'").join('\n   AND ') + ';').join('\n\n')}</pre>}
          {!changes.length && <p className="ed-empty">没有待写回的本地修改。</p>}
        </div></div>
      <footer className="ed-review-footer"><Icon name="info" /><span>写回后仍需提交当前会话，影响共享会话内全部表页。</span><span className="ed-spacer" /><Button quiet onClick={()=>setReview(false)}>继续编辑</Button><Button primary disabled={!rowCount} icon="upload" onClick={()=>{setSaved(prev=>[...changes,...prev]);setChanges([]);setReview(false);setTxDetail(true);setStatus('已写回 ' + rowCount + ' 行，等待提交');}}>写回 {rowCount} 行</Button></footer>
    </section>;
  }
  function renderDetail() {
    const canEdit = mode==='table'&&detailCell.col!==0;
    return <aside className="ed-detail" aria-label="完整值面板"><header className="ed-panel-title"><Icon name="panel" /><strong>{editingDetail?'编辑完整值':'完整值'}</strong><span className="ed-spacer" /><IconButton icon="close" label="关闭完整值，保留草稿" onClick={()=>setDetail(false)} /></header><div className="ed-detail-meta"><strong>{fields[detailCell.col][1]}</strong><span className="ed-mono">{fields[detailCell.col][0]}</span><small>第 {detailCell.row+1} 行 · {baseRows[detailCell.row][0]}</small><div><span className="ed-type">{fields[detailCell.col][2]}</span><span className="ed-muted">{editingDetail?'编辑中 · 尚未应用':canEdit?'本地草稿':'只读'}</span></div></div><div className="ed-detail-tabs"><button aria-pressed="true">文本</button><span className="ed-spacer" /><span className="ed-muted">{detailText.length} 字符</span></div><div className="ed-detail-editor"><span>1</span><textarea aria-label="单元格完整值" spellCheck={false} readOnly={!editingDetail} value={detailText} onChange={e=>setDetailText(e.target.value)} onKeyDown={e=>{if(e.ctrlKey&&e.key==='Enter'&&editingDetail){e.preventDefault();change(detailCell,detailText);setDetail(false);}}} /></div><div className="ed-detail-original"><span>原值</span><p>{baseRows[detailCell.row][detailCell.col]}</p></div><div className="ed-detail-note"><Icon name="info" /><span>{mode==='sql'?'多表关联结果只读。可到源表定位后编辑。':'应用后进入本地草稿，复核写回后才发送到数据库。'}</span></div><footer><Button quiet onClick={()=>setDetail(false)}>{editingDetail?'取消':'关闭'}</Button>{canEdit&&(editingDetail?<Button primary onClick={()=>{change(detailCell,detailText);setDetail(false);}}>应用到草稿 <kbd>Ctrl+Enter</kbd></Button>:<Button onClick={()=>setEditingDetail(true)}>编辑此值</Button>)}</footer></aside>;
  }
  async function copyRows() { await navigator.clipboard.writeText(baseRows.map(r=>r.slice(0,7).join('\t')).join('\n'));setStatus('已复制 28 行'); }
  function exportRows() {
    const blob=new Blob(['\ufeff'+[fields.slice(0,7).map(f=>f[0]).join(','),...baseRows.map(r=>r.slice(0,7).join(','))].join('\r\n')],{type:'text/csv;charset=utf-8'});
    const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='采购到货查询-设计稿示例.csv';a.click();URL.revokeObjectURL(a.href);
  }
  return <div className="ed-design" data-screen={screen}>
    <div className="ed-context"><Icon name="database" /><strong>NC 测试库</strong><span className="ed-env">测试</span><span className="ed-divider" /><span className="ed-mono">NC_TEST</span><Icon name="chevronDown" /><span className="ed-divider" /><span>{mode === 'sql' ? '独立会话 · SQL 1' : '共享会话'}</span><span className="ed-txmode"><Icon name="database" />手动提交</span><span className="ed-spacer" /><span className="ed-connected"><Icon name="check" />已连接</span><span className="ed-divider" /><span><Icon name={mode==='sql'?'lock':'edit'} />{mode==='sql'?'关联查询只读':'允许编辑'}</span></div>
    {saved.length > 0 && mode === 'table' && <div className="ed-transaction" role="status"><Icon name="clock" /><strong>{new Set(saved.map(c=>c.row)).size} 行已写回 · 待提交</strong>{txDetail && <span>提交或回滚作用于共享会话的全部改动</span>}<span className="ed-spacer" /><Button quiet onClick={()=>setConfirm('rollback')}>回滚当前会话</Button><Button onClick={()=>setConfirm('commit')}>提交当前会话</Button><IconButton icon={txDetail?'close':'info'} label={txDetail?'收起事务说明':'展开事务说明'} onClick={()=>setTxDetail(v=>!v)} /></div>}
    {mode==='sql' ? <>
      <div className="ed-command"><div className="ed-run-group"><Button primary icon={running?'stop':'play'} onClick={run}>{running?'停止执行':scope.startsWith('已选')?'执行选中 SQL':'执行当前语句'}</Button><button className="ed-run-more" aria-label="更多执行方式" aria-expanded={menu} onClick={()=>setMenu(v=>!v)}><Icon name="chevronDown" /></button>{menu&&<div className="ed-menu"><Button quiet onClick={()=>{run();setMenu(false);}}>执行当前语句 <kbd>Ctrl+Enter</kbd></Button><Button quiet onClick={()=>{run();setMenu(false);}}>执行整个脚本 <kbd>Alt+X</kbd></Button></div>}</div><span className="ed-scope">{scope}</span><span className="ed-divider" /><Button quiet icon="sliders" onClick={async()=>{const {format}=await import('sql-formatter');editor.current?.setValue(format(editor.current.getValue(),{language:'plsql',keywordCase:'upper'}));}}>格式化</Button><Button quiet icon="history" onClick={()=>{setHistory(v=>!v);setDetail(false);}}>历史</Button><span className="ed-spacer" /><span className="ed-shortcut">Ctrl+Enter 执行</span></div>
      <div className="ed-sql-workspace"><div className="ed-sql-main">
        <div className={'ed-editor-wrap ' + (layout==='results'?'is-hidden':'')} style={{height:layout==='editor'?'100%':splitHeight}}><CodeEditor onScope={setScope} onRun={run} onReady={e=>{editor.current=e;}} /></div>
        <div className="ed-result-header"><div className="ed-result-tabs"><button aria-pressed={!output} onClick={()=>setOutput(false)}><Icon name="database" />查询 1 <span>28</span></button><button aria-pressed={output} onClick={()=>setOutput(true)}><Icon name="terminal" />输出</button></div><div className="ed-split-handle" role="separator" aria-label="拖动调整 SQL 与结果区高度" aria-orientation="horizontal" tabIndex={0} onPointerDown={e=>{const y=e.clientY,h=splitHeight;e.currentTarget.setPointerCapture(e.pointerId);const move=(event:PointerEvent)=>setSplitHeight(Math.min(480,Math.max(170,h+event.clientY-y)));const end=()=>{window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',end);};window.addEventListener('pointermove',move);window.addEventListener('pointerup',end);}} onKeyDown={e=>{if(e.key==='ArrowUp'||e.key==='ArrowDown'){e.preventDefault();setSplitHeight(h=>Math.max(170,Math.min(480,h+(e.key==='ArrowUp'?-20:20))));}}}><i /></div><div className="ed-layout" aria-label="工作区布局">{(['editor','split','results'] as const).map((v,i)=><button key={v} aria-pressed={layout===v} onClick={()=>setLayout(v)}>{['编辑','分屏','结果'][i]}</button>)}</div></div>
        <div className={'ed-results ' + (layout==='editor'?'is-hidden':'')}>{output?<div className="ed-output"><p><span>14:32:08</span><Icon name="check" />查询执行完成 · 28 行 · 42 ms</p><pre>{editor.current?.getValue()||seedSql}</pre></div>:<><div className="ed-result-tools"><Button quiet icon="filter" onClick={()=>setFilterOpen(v=>!v)}>筛选</Button><span className="ed-muted"><Icon name="lock" />关联查询只读</span><span className="ed-spacer" /><Button quiet icon="copy" onClick={()=>void copyRows()}>复制</Button><Button quiet icon="download" onClick={exportRows}>导出</Button><Button quiet icon="panel" onClick={()=>showCell(active,true)}>完整值</Button></div>{renderFilter()}{renderGrid()}{renderStatus()}</>}</div>
      </div>{history&&<aside className="ed-history"><header className="ed-panel-title"><Icon name="history" /><strong>SQL 历史</strong><span className="ed-spacer" /><IconButton icon="close" label="关闭历史" onClick={()=>setHistory(false)} /></header><p className="ed-muted">NC 测试库 · 今天</p><strong>查询有效到货单</strong><small className="ed-muted">14:28 · 28 行 · 42 ms</small><pre>SELECT * FROM po_arriveorder{'\n'}WHERE dr = 0;</pre><Button onClick={()=>{editor.current?.executeEdits('design-history',[{range:editor.current.getSelection()!,text:'\nSELECT * FROM po_arriveorder WHERE dr = 0;\n'}]);setHistory(false);}}>插入光标处</Button><p className="ed-history-note">保留当前 SQL，插入后由你确认执行。</p></aside>}{detail&&renderDetail()}</div>
    </> : <>
      <div className="ed-object"><Icon name="database" /><strong className="ed-mono">po_arriveorder</strong><span className="ed-muted">采购到货单</span><span className="ed-divider" /><strong className="ed-object-tab">数据</strong><span className="ed-muted">结构</span><span className="ed-muted">索引</span><span className="ed-muted">DDL</span><span className="ed-spacer" /><span className="ed-muted ed-mono">Oracle</span></div>
      <div className="ed-table-command"><Button icon={running?'stop':'refresh'} onClick={run}>{running?'停止查询':'刷新数据'}</Button><Button quiet icon="filter" onClick={()=>setFilterOpen(v=>!v)}>筛选条件</Button><span className="ed-condition">DR = 0</span><span className="ed-spacer" /><Button quiet icon="clipboard" onClick={()=>{setPaste(true);setReview(false);setDetail(false);}}>粘贴检查</Button><Button quiet icon="panel" onClick={()=>showCell(active,true)}>完整值 <kbd>F4</kbd></Button><IconButton icon="keyboard" label="编辑快捷键" onClick={()=>setHelp(v=>!v)} /></div>
      {renderFilter()}<div className="ed-data-workspace"><div className="ed-table-main">{renderGrid()}{renderStatus()}</div>{detail&&renderDetail()}</div>
      {review?renderReview():changes.length>0&&<div className="ed-draft-bar"><Icon name="edit" /><strong>{rowCount} 行待写回</strong><span>{changes.length} 个字段 · 仅本地草稿</span><span className="ed-spacer" /><Button quiet onClick={()=>setConfirm('discard')}>放弃本地修改</Button><Button primary={!detail} quiet={detail} onClick={openReview}>复核并写回 {rowCount} 行 <kbd>Ctrl+S</kbd></Button></div>}
    </>}
    {paste&&<div className="ed-overlay" onMouseDown={e=>{if(e.target===e.currentTarget)setPaste(false);}}><section className="ed-paste" role="dialog" aria-modal="true" aria-labelledby="paste-title"><header className="ed-panel-title"><Icon name="clipboard" /><h2 id="paste-title">粘贴前检查</h2><span className="ed-spacer" /><IconButton icon="close" label="取消粘贴" onClick={()=>setPaste(false)} /></header><div className="ed-paste-body"><p>准备从第 {active.row+1} 行开始粘贴 <strong>20 个单元格</strong></p><div className="ed-paste-warning"><Icon name="alertTriangle" /><div><strong>4 个单元格不可编辑</strong><p>主键列 VBILLCODE 受保护。尚未应用任何数据。</p></div></div><table><thead><tr><th>范围</th><th>数量</th><th>检查结果</th></tr></thead><tbody><tr><td>到货单号 · VBILLCODE</td><td>4 格</td><td className="ed-warning">主键只读</td></tr><tr><td>日期、组织、供应商、数量</td><td>16 格</td><td className="ed-connected">可应用到草稿</td></tr></tbody></table><p className="ed-muted">仅应用可用项时，保留原行列位置。</p></div><footer><Button onClick={()=>setPaste(false)}>取消粘贴</Button><Button primary onClick={()=>{const values=['2026-11-29','华东采购中心（总部）','苏州恒远精密','52'];const start=Math.min(active.row,24);setChanges(Array.from({length:4},(_,r)=>values.map((v,i)=>({row:start+r,col:i+1,before:baseRows[start+r][i+1],after:v}))).flat());setPaste(false);}}>仅应用可用的 16 格</Button></footer></section></div>}
    {confirm&&<div className="ed-overlay"><section className="ed-confirm" role="dialog" aria-modal="true" aria-label="确认操作"><h2>{confirm==='discard'?'放弃本地修改？':confirm==='commit'?'提交共享会话？':'回滚共享会话？'}</h2><p>{confirm==='discard'?'这将移除当前表页的本地草稿，不影响已写回数据库的事务。':'该操作影响共享会话内所有表页已写回的修改。此处为交互演示，不连接真实数据库。'}</p><footer><Button onClick={()=>setConfirm(null)}>取消</Button><Button primary onClick={()=>{if(confirm==='discard')setChanges([]);else{if(confirm==="commit")setCommitted(prev=>[...saved,...prev]);setStatus(confirm==='commit'?'演示：共享会话已提交':'演示：共享会话已回滚');setSaved([]);}setConfirm(null);}}>{confirm==='discard'?'放弃草稿':confirm==='commit'?'提交当前会话':'回滚当前会话'}</Button></footer></section></div>}
    {help&&<aside className="ed-help"><header className="ed-panel-title"><strong>编辑快捷键</strong><span className="ed-spacer" /><IconButton icon="close" label="关闭快捷键" onClick={()=>setHelp(false)} /></header>{[['Enter / F2','编辑活动单元格'],['Shift+Enter','大文本编辑'],['F4','查看完整值'],['Ctrl+S','复核本地修改'],['Esc','取消当前输入 / 收起面板']].map(([k,t])=><p key={k}><kbd>{k}</kbd><span>{t}</span></p>)}<p className="ed-help-note">直接输入只改变活动格，批量修改使用粘贴。</p></aside>}
    <div className="ed-prototype-bar"><span><span className="ed-prototype-dot" />交互设计稿 · 模拟数据</span><nav aria-label="设计稿状态">{([['sql','SQL 查询'],['review','变更复核'],['text','长文本编辑'],['paste','粘贴检查'],['transaction','写回后待提交']] as const).map(([v,label])=><button key={v} aria-pressed={screen===v} onClick={()=>chooseScreen(v)}>{label}</button>)}</nav><span className="ed-spacer" /><span>1:1 · 跟随窗口尺寸</span></div>
  </div>;
}

await import('./db-workbench-review.mjs');
const { monaco } = await import('../lib/monacoSetup');
for (let i=0;i<240&&!document.querySelector('.dbx-console .view-line, .dbx-gc');i++) await new Promise(r=>setTimeout(r,50));
const body = document.querySelector('.wb-document-surface .wb-doc-body');
if (!body) throw new Error('工作台设计稿无法挂载。');
body.classList.add('ed-host');
const mount = document.createElement('div'); mount.className='ed-mount'; body.append(mount);
createRoot(mount).render(<Design />);
if(initialScreen!=='sql')document.getElementById('dbx-tab-review-table')?.click();
