import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Icon } from '../components/ui/icon';
import { Modal } from '../components/ui/Modal';
import { Button } from '../components/ui/button';
import { applyAppearance, type Appearance } from '../lib/appearance';
import { toggleTheme } from '../lib/theme';
import { applyUiDensity, type UiDensity } from '../lib/uiDensity';
import './material-review.css';

const scenes = [['table', '表数据'], ['db', 'SQL 工作台'], ['meta', '元数据联动']] as const;
type Scene = typeof scenes[number][0];
const importSample = 'VBILLCODE,ORG_NAME,NMONEY\nDH-DESIGN-0001,华东采购中心,15340\n';

function MaterialDesign() {
  const query = new URLSearchParams(location.search);
  const initial = query.get('scene');
  const [scene, setScene] = useState<Scene>(scenes.some(([key]) => key === initial) ? initial as Scene : 'table');
  const [proposed, setProposed] = useState(query.get('variant') !== 'current');
  const [density, setDensity] = useState(document.documentElement.dataset.uiDensity as UiDensity);
  const [appearance, setAppearance] = useState(document.documentElement.dataset.uiStyle as Appearance);
  const [dark, setDark] = useState(document.documentElement.classList.contains('dark'));
  const [notes, setNotes] = useState(false);
  const [labels, setLabels] = useState('details');

  useEffect(() => {
    document.documentElement.dataset.materialPreview = proposed ? 'proposed' : 'current';
    const url = new URL(location.href);
    url.searchParams.set('variant', proposed ? 'proposed' : 'current');
    history.replaceState(null, '', url);
  }, [proposed]);
  useEffect(() => { document.documentElement.dataset.resourceLabels = labels; }, [labels]);
  useEffect(() => {
    const sync = () => {
      setDensity(document.documentElement.dataset.uiDensity as UiDensity);
      setAppearance(document.documentElement.dataset.uiStyle as Appearance);
      setDark(document.documentElement.classList.contains('dark'));
    };
    const navigate = (event: Event) => {
      const tool = (event as CustomEvent<string>).detail;
      if (tool === 'meta') setScene('meta');
      if (tool === 'db') setScene(document.getElementById('dbx-tab-review-table')?.getAttribute('aria-selected') === 'true' ? 'table' : 'db');
    };
    const events = ['themechange', 'ui-density-change', 'appearancechange'];
    events.forEach(name => window.addEventListener(name, sync));
    window.addEventListener('ncforge-navigate', navigate);
    return () => {
      events.forEach(name => window.removeEventListener(name, sync));
      window.removeEventListener('ncforge-navigate', navigate);
    };
  }, []);

  function choose(next: Scene) {
    // A new fixture session gives each review scene deterministic example data.
    const url = new URL(location.href);
    url.searchParams.set('scene', next);
    url.searchParams.set('theme', dark ? 'dark' : 'light');
    url.searchParams.set('density', density);
    url.searchParams.set('appearance', appearance);
    if (next === 'table') url.searchParams.set('view', 'table'); else url.searchParams.delete('view');
    location.assign(url);
  }

  return <>
    <header className="material-review-bar" aria-label="工作台设计稿控制栏">
      <div className="material-review-brand"><strong>NCForge</strong><span>质感升级</span><small>1:1 · 示例数据</small></div>
      <select aria-label="设计场景" value={scene} onChange={event => choose(event.target.value as Scene)}>{scenes.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
      <div className="material-review-compare" role="group" aria-label="设计方案对照">
        <button type="button" aria-pressed={!proposed} onClick={() => setProposed(false)}>当前界面</button>
        <button type="button" aria-pressed={proposed} onClick={() => setProposed(true)}>升级方案</button>
      </div>
      <span className="material-review-spacer" />
      {scene === 'db' && <select aria-label="SQL 示例状态" defaultValue="" onChange={event => {
        window.dispatchEvent(new CustomEvent('ncforge-quality-sql-demo', { detail: event.target.value })); event.target.value = '';
      }}><option value="" disabled>状态演示</option><option value="normal">正常查询</option><option value="running">查询等待与停止</option><option value="pending">待提交事务</option><option value="multiple">多个结果</option></select>}
      <select aria-label="界面密度" value={density} onChange={event => applyUiDensity(event.target.value as UiDensity)}><option value="compact">紧凑</option><option value="standard">标准</option><option value="comfortable">舒适</option></select>
      <select aria-label="界面材质" value={appearance} onChange={event => applyAppearance(event.target.value as Appearance)}><option value="classic">经典实色</option><option value="glass">柔光玻璃</option></select>
      <button type="button" className="material-review-icon" aria-label={dark ? '切换浅色' : '切换深色'} title={dark ? '切换浅色' : '切换深色'} onClick={toggleTheme}><Icon name={dark ? 'sun' : 'moon'} size={16} /></button>
      <button type="button" className="material-review-notes" onClick={() => setNotes(true)}><Icon name="sliders" size={16} />方案说明</button>
    </header>
    <Modal open={notes} onClose={() => setNotes(false)} ariaLabel="工作台质感升级说明" className="modal-surface material-review-dialog">
      <header><div><h2>工作台质感升级</h2><p>当前真实组件上的视觉提案 · 保留操作与紧凑布局</p></div><button type="button" className="material-review-icon" aria-label="关闭方案说明" onClick={() => setNotes(false)}><Icon name="close" size={16} /></button></header>
      <div className="material-review-body">
        <p>顶部切换“当前界面 / 升级方案”可就地对照，查询、输入和选择继续保留。切换设计场景会重新载入示例会话。</p>
        <dl className="material-review-changes">
          <dt>表数据</dt><dd>资源名更易区分；正文保持连续，表头与细线分工；导出菜单、导入映射与本地草稿复核使用真实组件。</dd>
          <dt>SQL 工作台</dt><dd>执行操作优先，连接与事务就近；可演示等待、停止、待提交与多个结果。</dd>
          <dt>元数据联动</dt><dd>组件身份、查看方式、内容页签与编辑动作有各自权重；模型可收起，字段与属性继续联动。</dd>
          <dt>光影与材质</dt><dd>经典实色强调清晰分区；柔光玻璃保留柔光底色、半透明框架和浅色按钮材质。菜单与模态使用柔影及局部磨砂，正文保持清晰实底；深色以表面差和顶边微光表达高度。</dd>
        </dl>
        <label className="material-review-setting">资源对象排版<select aria-label="资源对象排版" value={labels} onChange={event => setLabels(event.target.value)}><option value="details">技术名与中文说明</option><option value="technical">紧凑技术名</option></select></label>
        <div className="material-elevation-samples" aria-label="表面高度示意"><span>正文工作面</span><span>接触面</span><span>菜单浮层</span><span>任务确认层</span></div>
        <p className="material-review-boundary">体验导入：表数据 → 导入 → 选择本机示例文件 → 列映射。体验复核：双击采购组织单元格修改 → Enter → Ctrl+S。所有数据库操作仅作用于示例内存数据。</p>
        <a className="material-review-sample" href={'data:text/csv;charset=utf-8,' + encodeURIComponent(importSample)} download="到货单示例.csv">下载导入示例 CSV</a>
        <p className="material-review-boundary">字段及接口映射密度已同步虚拟滚动与选中定位。当前预览不代替目标机 RDP 和真实数据库验收。</p>
      </div>
      <footer><span>设计稿比例 100% · 无整体缩放</span><Button onClick={() => setNotes(false)}>开始查看</Button></footer>
    </Modal>
  </>;
}

createRoot(document.getElementById('material-review-root')!).render(<MaterialDesign />);
