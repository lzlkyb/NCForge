import { useEffect, useState } from 'react';
import { Icon, type IconName } from '../components/ui/icon';
import { Button } from '../components/ui/button';
import { Modal } from '../components/ui/Modal';

export type FlowState = 'idle' | 'running' | 'cancelling' | 'cancelled' | 'failed' | 'success';
export const flowSteps = ['编译改动模块', '投送编译产物', '启动 NC 中间件', '等待客户端就绪'];
export function useDesignFlow() {
  const [state,setState] = useState<FlowState>('idle');
  const [step,setStep] = useState(0);
  const [fail,setFail] = useState(false);
  useEffect(() => {
    if (state === 'cancelling') { const id=setTimeout(()=>setState('cancelled'),500);return ()=>clearTimeout(id); }
    if (state !== 'running') return;
    const id=setTimeout(()=>{
      if(fail && step===1)setState('failed');
      else if(step===flowSteps.length-1)setState('success');
      else setStep(v=>v+1);
    },1100);
    return ()=>clearTimeout(id);
  },[state,step,fail]);
  return {state,step,fail,setFail,start:()=>{setStep(0);setState('running');},retry:()=>{setFail(false);setState('running');},cancel:()=>setState('cancelling')};
}
export type DesignFlow = ReturnType<typeof useDesignFlow>;
export function FlowPanel({flow,onClose,onLogs,onPatch}: {flow:DesignFlow;onClose:()=>void;onLogs:()=>void;onPatch:()=>void}) {
  const busy=flow.state==='running'||flow.state==='cancelling';
  const title=flow.state==='success'?'开发环境已就绪':flow.state==='failed'?'投送失败，已保留编译结果':flow.state==='cancelled'?'开发流程已取消':flow.state==='cancelling'?'正在等待当前步骤停止':'开始开发';
  return <section className="quality-flow" data-state={flow.state} aria-label="开发流程">
    <header><Icon name="play" size={16}/><strong>{title}</strong><span className="quality-spacer"/><span className="quality-muted">nc-purchase · 测试环境</span><button className="quality-icon" title="收起流程，任务继续" aria-label="收起开发流程" onClick={onClose}><Icon name="close" size={16}/></button></header>
    <ol className="quality-steps">{flowSteps.map((name,i)=>{
      const done=flow.state==='success'||i<flow.step;
      const active=i===flow.step;
      const icon:IconName=done?'check':active&&busy?'spinner':active&&flow.state==='failed'?'alert':'clock';
      return <li key={name} data-current={active&&flow.state!=='success'||undefined} data-done={done||undefined}><Icon name={icon} className={icon==='spinner'?'animate-spin':undefined} size={16}/><div><strong>{name}</strong><small>{done?'已完成':active&&flow.state==='running'?'处理中…':active&&flow.state==='failed'?'连接不可用 · 可重试':active&&flow.state==='cancelled'?'已停止':'等待上一步'}</small></div></li>;
    })}</ol>
    <div className="quality-flow-body" role="status">{flow.state==='failed'?<><Icon name="alert" size={20}/><div><strong>无法连接示例投送目录</strong><p>检查目录可用性后，从投送步骤继续，无需重新编译。</p></div></>:flow.state==='success'?<><Icon name="check" size={20}/><div><strong>中间件与客户端均已就绪</strong><p>可以继续编辑代码；如需定位业务异常，可直接进入日志排查。</p></div></>:<><Icon name={busy?'spinner':'info'} className={busy?'animate-spin':undefined} size={20}/><div><strong>{busy?flowSteps[flow.step]:'保留已完成步骤的结果'}</strong><p>{busy?'可继续编辑或切换页面；收起面板不会停止任务。':'取消不会撤销已完成的投送。再次开始将重新核对全部阶段。'}</p></div></>}</div>
    <footer><span className="quality-muted">{busy?'任务进行中 · 在任务入口可随时找回':'步骤结果保留在本次设计稿会话'}</span><span className="quality-spacer"/>{busy?<Button variant="outline" disabled={flow.state==='cancelling'} onClick={flow.cancel}>{flow.state==='cancelling'?'等待停止确认…':'停止流程'}</Button>:flow.state==='failed'?<Button onClick={flow.retry}>重试投送并继续</Button>:<><Button variant="ghost" onClick={onLogs}>日志排查</Button><Button variant="outline" onClick={onPatch}>检查改动并出补丁</Button><Button onClick={flow.start}>重新开始</Button></>}</footer>
  </section>;
}
const patchFiles=[['OrderServiceImpl.java','nc/impl/po/OrderServiceImpl.class','编译已通过'],['OrderRepository.java','nc/impl/po/OrderRepository.class','编译已通过'],['purchase-schema.sql','sql/purchase-schema.sql','附带 SQL']];
export function PatchPanel({onCode}: {onCode:()=>void}) {
  const [selected,setSelected]=useState([true,true,true]);
  const [description,setDescription]=useState('采购到货单查询参数校验');
  const [error,setError]=useState('');
  const [state,setState]=useState<'ready'|'running'|'done'|'cancelled'>('ready');
  const [manifest,setManifest]=useState(false);
  useEffect(()=>{if(state!=='running')return;const id=setTimeout(()=>setState('done'),1500);return()=>clearTimeout(id);},[state]);
  const count=selected.filter(Boolean).length;
  const submit=()=>{if(!description.trim()){setError('请填写改动描述，便于识别补丁用途。');document.querySelector<HTMLInputElement>('#quality-patch-name')?.focus();return;}if(!count){setError('至少选择一个补丁文件。');return;}setError('');setState('running');};
  const download=()=>{
    const blob=new Blob([JSON.stringify({description,files:patchFiles.filter((_,i)=>selected[i]).map(f=>f[1])},null,2)],{type:'application/json'});
    const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='NCForge-设计稿示例补丁清单.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  return <section className="quality-patch" aria-label="补丁出包设计">
    <header className="quality-page-heading"><div><h1>检查改动并生成补丁</h1><p>核对文件范围、编译结果与落位，一次完成出包。</p></div><Button variant="outline" onClick={onCode}><Icon name="arrowLeft" size={16}/>返回代码</Button></header>
    <div className="quality-patch-context"><Icon name="folder" size={20}/><strong>nc-purchase</strong><span>工作副本 · r128</span><span className="quality-spacer"/><span className="quality-ok"><Icon name="check" size={16}/>编译结果有效</span></div>
    <label className="quality-field" htmlFor="quality-patch-name"><strong>改动描述</strong><input id="quality-patch-name" value={description} onChange={e=>{setDescription(e.target.value);setError('');setState('ready');}} disabled={state==='running'} aria-invalid={!!error}/></label>
    {error&&<p className="quality-error" role="alert">{error}</p>}
    <div className="quality-section-head"><strong>补丁文件 <span className="quality-muted">{count} / 3 项</span></strong><span className="quality-muted">只打包已勾选内容</span></div>
    <div className="quality-patch-scroll"><table><thead><tr><th>文件</th><th>补丁内落位</th><th>状态</th></tr></thead><tbody>{patchFiles.map((file,i)=><tr key={file[0]}><td><label><input type="checkbox" checked={selected[i]} disabled={state==='running'} onChange={()=>{setSelected(v=>v.map((x,j)=>j===i?!x:x));setState('ready');setError('');}}/><Icon name={i===2?'file':'javaClass'} size={16}/>{file[0]}</label></td><td className="quality-mono">{file[1]}</td><td><span className={i===2?'quality-muted':'quality-ok'}>{file[2]}</span></td></tr>)}</tbody></table></div>
    <div className="quality-destination"><Icon name="folder" size={20}/><div><strong>输出目录</strong><p className="quality-mono">D:\NCForge-demo\patches\采购到货单查询参数校验</p></div><span className="quality-spacer"/><span className="quality-muted">设计稿示例位置</span></div>
    {state==='running'&&<div className="quality-inline-state" role="status"><Icon name="spinner" className="animate-spin" size={20}/>正在生成补丁清单与校验信息…<span className="quality-spacer"/><Button variant="ghost" onClick={()=>setState('cancelled')}>取消出包</Button></div>}
    {state==='cancelled'&&<div className="quality-inline-state" role="status">已取消本次出包，文件选择与描述已保留。</div>}
    {state==='done'&&<div className="quality-inline-state" data-success role="status"><Icon name="check" size={20}/><div><strong>示例补丁已准备好</strong><p>{count} 个文件 · 生成清单可下载检查</p></div><span className="quality-spacer"/><Button variant="outline" onClick={()=>setManifest(true)}>查看清单</Button><Button onClick={download}>下载示例清单</Button></div>}
    <footer><Icon name="info" size={16}/><span>文件范围与目标落位确认后再生成；出包不提交版本控制。</span><span className="quality-spacer"/><Button isLoading={state==='running'} loadingText="正在生成…" onClick={submit}>{state==='done'?'重新生成':'生成补丁'}</Button></footer>
    <Modal open={manifest} onClose={()=>setManifest(false)} ariaLabel="补丁文件清单" className="quality-modal modal-surface"><header><h2>补丁文件清单</h2><button className="quality-icon" aria-label="关闭补丁清单" onClick={()=>setManifest(false)}><Icon name="close"/></button></header><pre>{patchFiles.filter((_,i)=>selected[i]).map(f=>f[1]).join(String.fromCharCode(10))}</pre><footer><Button onClick={download}>下载示例清单</Button></footer></Modal>
  </section>;
}
