import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';
import { Icon } from '../components/ui/icon';
import { Button } from '../components/ui/button';
import { Modal } from '../components/ui/Modal';
import { toggleTheme } from '../lib/theme';
import { applyUiDensity, type UiDensity } from '../lib/uiDensity';
import { applyAppearance } from '../lib/appearance';
import { requestOpenFile } from '../lib/openFileRequest';
import { setSession } from '../lib/workspaceSession';
import { FlowPanel, PatchPanel, useDesignFlow } from './quality-flow';
import { previewScopedCopy } from './quality-copy';
import { CompactSqlLayout } from './quality-sql-toolbar';
import { CompactDataWorkbench } from './quality-data-chrome';
import './quality-design.css';
import './quality-sql-toolbar.css';

type Scene='db'|'table'|'files'|'logs'|'patch'|'meta'|'settings';
const scenes: [Scene,string][]=[['db','数据库查询'],['table','表数据与变更'],['files','代码与开发'],['logs','日志排查'],['patch','补丁出包'],['meta','元数据'],['settings','设置中心']];
const notes=[
  ['文字与显示','沿用内置 Noto Sans SC / JetBrains Mono。字体采样展示当前浏览器数据，不能代替目标机 RDP 诊断。'],
  ['间距与控件','沿用真实 32px 控件、36px 工具栏、三档密度。组内紧、组间松，统一对齐。'],
  ['层级与布局','恢复 0.7.0 的单行工具栏骨架；历史和片段收进更多，布局合并为一个入口。窄面板按需切两行，事务待办仍明确展示。'],
  ['表数据与结果区','表数据默认四层合为两条；整表条件与本页筛选明确分开。SQL 单结果在宽面板合并页签和操作，双栏与窄窗保留必要分层。'],
  ['导入与导出','表数据的导出菜单区分当前结果与整表 INSERT；导入明确写入此表。复制保留格式可见，导出范围在真实窗口复核。'],
  ['等待与后台任务','查询沿用真实任务反馈；开发流程可演示成功、失败、重试、取消和收起后继续。'],
  ['开发与排错','开发入口放在代码上下文；日志可定位到示例源码，保留返回入口。'],
  ['审查与出包','复用真实数据编辑与变更复核；补丁方案演示选择、校验、生成、取消和清单下载。'],
  ['实现与验证','真实应用外壳、页面、Monaco、图标与字体直接复用；提案 CSS 与流程只在设计入口生效。'],
];
const navigate=(key:string)=>window.dispatchEvent(new CustomEvent('ncforge-navigate',{detail:key}));
const requestedScene=new URLSearchParams(location.search).get('scene');
const initialScene:Scene=scenes.some(([key])=>key===requestedScene)?requestedScene as Scene:'db';
function Design() {
  const [scene,setScene]=useState<Scene>(initialScene);
  const [proposed,setProposed]=useState(new URLSearchParams(location.search).get('variant')!=='current');
  const [help,setHelp]=useState(false),[fonts,setFonts]=useState(false),[tasks,setTasks]=useState(false);
  const [flowOpen,setFlowOpen]=useState(false),[sourceReturn,setSourceReturn]=useState(false);
  const [hosts,setHosts]=useState<{main:HTMLElement|null;document:HTMLElement|null;tools:HTMLElement|null;toolbar:HTMLElement|null}>({main:null,document:null,tools:null,toolbar:null});
  const [dark,setDark]=useState(document.documentElement.classList.contains('dark'));
  const [density,setDensity]=useState(document.documentElement.dataset.uiDensity as UiDensity);
  const [material,setMaterial]=useState(document.documentElement.dataset.uiStyle||'classic');
  const flow=useDesignFlow();
  const active=flow.state==='running'||flow.state==='cancelling';
  useEffect(()=>{
    const refresh=()=>setHosts(prev=>{const next={main:document.querySelector<HTMLElement>('.wb-main'),document:document.querySelector<HTMLElement>('.wb-doc-body'),tools:document.querySelector<HTMLElement>('.wb-editor-tools'),toolbar:document.querySelector<HTMLElement>('.dbx-execution-bar')};return prev.main===next.main&&prev.document===next.document&&prev.tools===next.tools&&prev.toolbar===next.toolbar?prev:next;});
    let lastTool=document.querySelector<HTMLElement>('.wb-root')?.dataset.tool;refresh();const observer=new MutationObserver(()=>{refresh();const tool=document.querySelector<HTMLElement>('.wb-root')?.dataset.tool;if(tool&&tool!==lastTool){lastTool=tool;if(tool==='db')setScene(prev=>prev==='table'?'table':'db');else if(['files','logs','meta','settings'].includes(tool))setScene(tool as Scene);else if(tool==='svn')setScene('patch');}});observer.observe(document.getElementById('root')!,{childList:true,subtree:true,attributes:true,attributeFilter:['data-tool']});return()=>observer.disconnect();
  },[]);
  useEffect(()=>{
    const sync=()=>{setDark(document.documentElement.classList.contains('dark'));setDensity(document.documentElement.dataset.uiDensity as UiDensity);setMaterial(document.documentElement.dataset.uiStyle||'classic');};
    ['themechange','ui-density-change','appearancechange'].forEach(e=>window.addEventListener(e,sync));return()=>['themechange','ui-density-change','appearancechange'].forEach(e=>window.removeEventListener(e,sync));
  },[]);
  useEffect(()=>{document.documentElement.dataset.quality=proposed?'proposed':'current';},[proposed]);
  useEffect(()=>proposed?previewScopedCopy():undefined,[proposed]);
  useEffect(()=>{hosts.document?.classList.toggle('quality-patch-host',proposed&&scene==='patch');return()=>hosts.document?.classList.remove('quality-patch-host');},[hosts.document,proposed,scene]);
  function choose(next:Scene) {
    setScene(next);setTasks(false);
    navigate(next==='table'?'db':next==='patch'?'svn':next);
    setSession({panelOpen:false});
    if(next==='db'||next==='table')setTimeout(()=>document.getElementById(next==='table'?'dbx-tab-review-table':'dbx-tab-review-sql')?.click(),100);
    if(next==='files')requestOpenFile({path:['D:','NCForge-demo','nc-purchase','OrderServiceImpl.java'].join(String.fromCharCode(92)),line:15});
    if(next==='meta')setTimeout(()=>{if(document.querySelector<HTMLElement>('.wb-root')?.dataset.tool==='meta')document.querySelector<HTMLButtonElement>('.meta-entry')?.click();},400);
    const url=new URL(location.href);url.searchParams.set('scene',next);history.replaceState({},'',url);
  }
  useEffect(()=>{choose(initialScene);},[]);
  useEffect(()=>{
    const onNav=(e:Event)=>{const key=(e as CustomEvent<string>).detail;if(key==='db')setScene(prev=>prev==='table'?'table':'db');else if(key==='files'||key==='logs'||key==='meta'||key==='settings')setScene(key);else if(key==='svn')setScene('patch');};
    window.addEventListener('ncforge-navigate',onNav);return()=>window.removeEventListener('ncforge-navigate',onNav);
  },[]);
  useEffect(()=>{
    if(!proposed||scene!=='logs')return;
    const click=(e:MouseEvent)=>{const button=(e.target as HTMLElement).closest('button');if(button?.textContent?.includes('查类名')){e.preventDefault();e.stopPropagation();setSourceReturn(true);choose('files');}};
    document.addEventListener('click',click,true);return()=>document.removeEventListener('click',click,true);
  },[proposed,scene]);
  const begin=()=>{flow.start();setFlowOpen(true);};
  const applyDensity=(value:UiDensity)=>{applyUiDensity(value);setDensity(value);};
  return <>
    <div className="quality-review-bar" aria-label="设计稿控制栏"><div className="quality-review-brand"><strong>NCForge</strong><span>1:1 交互设计稿</span><i/> <small>示例数据</small></div>
      <label className="quality-scene"><span className="sr-only">设计场景</span><select aria-label="设计场景" value={scene} onChange={e=>choose(e.target.value as Scene)}>{scenes.map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
      <div className="quality-segment" aria-label="方案对比"><button aria-pressed={!proposed} onClick={()=>setProposed(false)}>当前真实 UI</button><button aria-pressed={proposed} onClick={()=>setProposed(true)}>优化方案</button></div><span className="quality-spacer"/>
      {scene==='db'&&<select aria-label="SQL 状态演示" defaultValue="" onChange={e=>{window.dispatchEvent(new CustomEvent('ncforge-quality-sql-demo',{detail:e.target.value}));e.target.value='';}}><option value="" disabled>SQL 状态演示</option><option value="normal">正常</option><option value="running">执行中（可停止）</option><option value="pending">待提交（3 行）</option><option value="multiple">双结果（可切双栏）</option></select>}
      <select aria-label="界面密度" value={density} onChange={e=>applyDensity(e.target.value as UiDensity)}><option value="compact">紧凑</option><option value="standard">标准</option><option value="comfortable">舒适</option></select>
      <select aria-label="界面材质" value={material} onChange={e=>{applyAppearance(e.target.value as 'classic'|'glass');setMaterial(e.target.value);}}><option value="classic">经典</option><option value="glass">柔光玻璃</option></select>
      <button className="quality-icon" onClick={()=>{toggleTheme();setDark(!dark);}} aria-label={dark?'切换浅色':'切换深色'} title={dark?'切换浅色':'切换深色'}><Icon name={dark?'sun':'moon'} size={16}/></button>
      {proposed&&flow.state!=='idle'&&<button className="quality-task-entry" aria-label="查看开发任务" onClick={()=>setTasks(true)}><Icon name={active?'spinner':flow.state==='success'?'check':'activity'} size={16}/>{active?'任务 · 进行中':flow.state==='success'?'任务 · 已就绪':flow.state==='failed'?'任务 · 失败':'任务 · 已取消'}</button>}
      <button className="quality-text-button" onClick={()=>setFonts(true)}>字体采样</button><button className="quality-text-button" onClick={()=>setHelp(true)}>查看改动</button>
    </div>
    {proposed&&hosts.toolbar&&scene==='db'&&createPortal(<CompactSqlLayout toolbar={hosts.toolbar}/>,hosts.toolbar)}
    {proposed&&(scene==='db'||scene==='table')&&<CompactDataWorkbench/>}
    {proposed&&hosts.tools&&scene==='files'&&createPortal(<div className="quality-code-actions">{sourceReturn&&<Button size="sm" variant="ghost" onClick={()=>{setSourceReturn(false);choose('logs');}}><Icon name="arrowLeft" size={16}/>返回原日志</Button>}<Button size="sm" variant="outline" onClick={()=>{setFlowOpen(true);if(flow.state==='idle')begin();}}><Icon name={active?'spinner':'play'} size={16}/>{active?'开发进行中':'开始开发'}</Button></div>,hosts.tools)}
    {proposed&&hosts.main&&flowOpen&&scene==='files'&&createPortal(<FlowPanel flow={flow} onClose={()=>setFlowOpen(false)} onLogs={()=>choose('logs')} onPatch={()=>choose('patch')}/>,hosts.main)}
    {proposed&&hosts.document&&scene==='patch'&&createPortal(<PatchPanel onCode={()=>choose('files')}/>,hosts.document)}
    <Modal open={tasks} onClose={()=>setTasks(false)} ariaLabel="开发任务详情" className="quality-modal modal-surface"><header><h2>开发任务</h2><button className="quality-icon" aria-label="关闭任务详情" onClick={()=>setTasks(false)}><Icon name="close"/></button></header><p>nc-purchase · {active?'正在执行':flow.state==='success'?'已完成':flow.state==='failed'?'失败，可继续':'已取消'}</p><p className="quality-muted">切换页面或关闭详情后，进行中的任务继续运行。</p><footer>{active&&<Button variant="outline" disabled={flow.state==='cancelling'} onClick={flow.cancel}>停止流程</Button>}<Button onClick={()=>{choose('files');setFlowOpen(true);}}>返回来源</Button></footer></Modal>
    <Modal open={help} onClose={()=>setHelp(false)} ariaLabel="设计稿改动与操作说明" className="quality-modal quality-notes modal-surface"><header><div><h2>本轮设计改动</h2><p>基于真实页面，保留 NC 开发工具的阅读密度。</p></div><button className="quality-icon" aria-label="关闭改动说明" onClick={()=>setHelp(false)}><Icon name="close"/></button></header><div className="quality-notes-list">{notes.map(([title,text])=><div key={title}><strong>{title}</strong><p>{text}</p></div>)}</div><label className="quality-failure"><input type="checkbox" checked={flow.fail} disabled={active} onChange={e=>flow.setFail(e.target.checked)}/>下次开始开发时演示投送失败</label><footer><Button variant="outline" onClick={()=>{setHelp(false);choose('files');}}>体验开发流程</Button><Button onClick={()=>setHelp(false)}>开始查看</Button></footer></Modal>
    <Modal open={fonts} onClose={()=>setFonts(false)} ariaLabel="字体与显示采样" className="quality-modal modal-surface"><header><h2>字体与显示采样</h2><button className="quality-icon" aria-label="关闭字体采样" onClick={()=>setFonts(false)}><Icon name="close"/></button></header><p className="quality-muted">当前浏览器采样；远程机字体问题仍需导出显示诊断定位。</p><div className="quality-font-sample">数据库连接查询结果中文 · 采购到货单<br/><strong>数据库连接查询结果中文 · 采购到货单</strong></div><pre className="quality-font-sample">NCForge SQL 0123456789 Il1 O0 SELECT{String.fromCharCode(10)}SELECT * FROM NC_TEST.PO_ARRIVEORDER;</pre><dl className="quality-font-data"><dt>设备像素比</dt><dd>{window.devicePixelRatio}</dd><dt>CSS 视口</dt><dd>{innerWidth} × {innerHeight}</dd><dt>字体状态</dt><dd>{document.fonts.status}</dd><dt>设计稿比例</dt><dd>100% · 无整体缩放</dd></dl><footer><Button onClick={()=>setFonts(false)}>关闭</Button></footer></Modal>
  </>;
}
document.documentElement.classList.add('quality-preview');
createRoot(document.getElementById('quality-review-root')!).render(<Design/>);
