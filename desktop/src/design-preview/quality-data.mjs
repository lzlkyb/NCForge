// Isolated, memory-only browser fixture: never touches business files or servers.
export const fixtureRoot = ['D:','NCForge-demo','nc-purchase'].join(String.fromCharCode(92));
export const fixtureFile = fixtureRoot + String.fromCharCode(92) + 'OrderServiceImpl.java';
const sources = {
  'OrderServiceImpl.java': ['package nc.impl.po;', '', 'import nc.vo.po.OrderVO;', 'import nc.vo.pub.BusinessException;', '', 'public class OrderServiceImpl {', '    private final OrderRepository repository;', '', '    public OrderServiceImpl(OrderRepository repository) {', '        this.repository = repository;', '    }', '', '    public OrderVO findByCode(String orderCode) throws BusinessException {', '        if (orderCode == null || orderCode.isBlank()) {', '            throw new BusinessException("到货单号不能为空");', '        }', '        return repository.findByCode(orderCode);', '    }', '}'].join('\n'),
  'OrderRepository.java': 'package nc.impl.po;\n\nimport nc.vo.po.OrderVO;\n\npublic interface OrderRepository {\n    OrderVO findByCode(String orderCode);\n}',
  'OrderVO.java': 'package nc.vo.po;\n\npublic class OrderVO {\n    private String vbillcode;\n    private String orgName;\n    private double money;\n}',
  'purchase-schema.sql': 'SELECT * FROM NC_TEST.PO_ARRIVEORDER WHERE DR = 0;',
};
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
let config = {workspace_root:fixtureRoot,nc_home:null,autostart_enabled:false,lang_enabled:false,lang_auto_start:false,linked_overrides:[],auto_compile:false,deploy_on_start:false};
const fileName = path => path?.replaceAll(String.fromCharCode(92),'/').split('/').pop();
const fileContent = path => ({text:sources[fileName(path)] ?? sources['OrderServiceImpl.java'],encoding:'UTF-8',hasBom:false,eol:'LF',lossless:true,size:784,mtimeMs:1});
const project = {name:'nc-purchase',root:fixtureRoot,origin:'primary',depth:0,exported:true,classDirs:[],disabled:false,hasClasspath:true};
const changes=['OrderServiceImpl.java','OrderRepository.java','purchase-schema.sql'].map(rel=>({root:fixtureRoot,path:fixtureRoot+String.fromCharCode(92)+rel,rel,module:'pu',letter:'M',status:'modified',revision:128,isDir:false,ignored:false,mtimeMs:Date.now()}));
const entry = (index, slow = false) => ({logger:slow?'warningsql':'nc-log',file:slow?'warningsql.log':'nc-log.log',lineNo:48+index*12,ts:'2026-12-05 10:24:'+String(30-index).padStart(2,'0'),callId:'1796437470000-128',thread:'http-worker-7',userId:null,remoteCall:'nc.impl.po.OrderServiceImpl',level:slow?'WARN':'ERROR',msg:slow?'SELECT * FROM NC_TEST.PO_ARRIVEORDER WHERE DR = 0;':'到货单查询失败：单据编号不能为空',stack:slow?[]:['nc.vo.pub.BusinessException: 到货单号不能为空','    at nc.impl.po.OrderServiceImpl.findByCode(OrderServiceImpl.java:15)','    at nc.bs.framework.common.InvocationHandler.invoke(InvocationHandler.java:82)'],stackTruncated:false,costMs:slow?1540:null,rowCount:slow?28:null,verdict:{rule:slow?'slow-sql':'business-exception',severity:slow?'slow':'error',title:slow?'查询耗时 1540ms':'到货单查询失败',cause:slow?'采购到货单查询超过 1000ms 阈值。':'查询参数缺少单据编号，业务校验中断了本次请求。',action:slow?'检查过滤条件与执行计划。':'检查调用参数，并定位 OrderServiceImpl.java 第 15 行。',jump:slow?{kind:'table',table:'PO_ARRIVEORDER'}:{kind:'source',class:'nc.impl.po.OrderServiceImpl'}}});
const logs=[entry(0),entry(1,true),{...entry(2),msg:'采购组织信息未找到',verdict:{...entry(2).verdict,title:'采购组织信息未找到',cause:'示例组织编码在当前上下文中不存在。',action:'核对采购组织和数据权限。'}}];
const metaPath=fixtureRoot+String.fromCharCode(92)+'pu_arrival.bmf';
const attrs=[['pk_arriveorder','到货单主键','VARCHAR2',true],['vbillcode','到货单号','VARCHAR2',false],['dbilldate','到货日期','DATE',false],['pk_org','采购组织','VARCHAR2',false],['nmoney','含税金额','NUMBER',false]].map(([name,displayName,dbType,isKey],i)=>({id:name,name,field:name,displayName,typeName:dbType==='NUMBER'?'UFDouble':'String',typeDisplayName:dbType==='NUMBER'?'数值':'字符串',dataType:dbType,style:'',dbType,fieldType:dbType,length:dbType==='VARCHAR2'?40:null,precision:dbType==='NUMBER'?2:null,isKey,nullable:!isKey,defaultValue:'',refModel:'',sequence:i,refTarget:'',raw:''}));
const metaEntry={path:metaPath,module:'pu',origin:'workspace',name:'pu_arrival',displayName:'采购到货单',namespace:'nc.vo.po',version:1,entityCount:1,attrCount:attrs.length,enumCount:0,size:4200,mtimeMs:1,error:null};
const metaDetail={path:metaPath,encoding:'UTF-8',eol:'LF',bom:false,size:4200,sha256:'demo-only',mtimeMs:1,component:{id:'pu_arrival',name:'pu_arrival',displayName:'采购到货单',namespace:'nc.vo.po',ownModule:'pu',genCodeStyle:'standard',version:1,mainEntity:'ArrivalVO',industry:'',metaType:'bill'},entities:[{id:'ArrivalVO',name:'ArrivalVO',displayName:'到货单主表',fullClass:'nc.vo.po.ArrivalVO',table:'po_arriveorder',accessor:'',isPrimary:true,keyAttrId:'pk_arriveorder',attrs,raw:'',interfaceIds:[],mappings:[]}],enums:[],relations:[],interfaces:[],references:[],dependencies:[],issues:[],unknownTags:[]};
export async function qualityIPC(cmd,args={}) {
  let value;
  switch(cmd) {
    case 'get_config': value=config;break;
    case 'save_config':case 'patch_config': config={...config,...(args.patch ?? args.config ?? {})};value=null;break;
    case 'get_app_info':value={version:'0.7.0',platform:'windows',running:false};break;
    case 'get_workspace':value=fixtureRoot;break;
    case 'workspace_recent':value=[fixtureRoot];break;
    case 'tree_projects':value=[project];break;
    case 'workspace_projects':value=[project];break;
    case 'fs_list_dir':value=Object.keys(sources).map(name=>({name,isDir:false,size:784}));break;
    case 'fs_read_file':value=fileContent(args.path);break;
    case 'fs_read_file_preview':value={kind:'text',content:fileContent(args.path)};break;
    case 'fs_write_file':sources[fileName(args.path)]=args.text;value=2;break;
    case 'search_list_files':value={files:Object.keys(sources),truncated:false};break;
    case 'fs_encoding_marks':case 'req_list':case 'req_archive_list':case 'fs_bookmarks':value=[];break;
    case 'req_state':case 'req_prune':value={reqs:[],current:null,files:[],journal:{dir:null,found:false,lastAtMs:0,more:false}};break;
    case 'nc_home_probe':value={root:null};break;
    case 'storage_usage':value={categories:Object.fromEntries(['temporary','cache','components','local'].map(k=>[k,{bytes:0,incomplete:false}])),freeBytes:50e9,totalBytes:250e9,sampledAt:Date.now(),languageBusy:false};break;
    case 'storage_preview':value={id:1,incomplete:false,entries:[]};break;
    case 'server_status':case 'client_status':value={state:'stopped',runId:null,pid:null,startedAtMs:null,uptimeMs:null,port:80,host:'localhost',serverReachable:false,portAddress:'127.0.0.1',portFromConfig:false,portConfigPath:'prop.xml',portOwner:null,portOwnedBySelf:false,logPath:'server.log',logSize:0,java:null,classpathEntries:0,mainClass:'nc.starter.test.JStarter',commandLine:'',exitCode:null,reason:null,projectRoot:fixtureRoot,ncHome:null,heapMb:4096,defaultHeapMb:4096,debugPort:null};break;
    case 'server_log':case 'client_log':value={text:'',offset:0};break;
    case 'service_log_tail':case 'service_log_read':value={text:'',startOffset:0,offset:0,fileId:'demo-log',size:0,eof:true,reset:false,truncated:false,lineOffsets:[]};break;
    case 'svn_info':value={root:fixtureRoot,url:'https://example.invalid/svn/nc-purchase',revision:128,host:'example.invalid',user:'demo',hasPassword:false,credentialSource:'none',bridgeAlive:true};break;
    case 'svn_status':value={changes:{groups:[{root:fixtureRoot,module:'pu',items:changes}],shown:3,total:3,ignored:0},scanned:3,generatedAtMs:Date.now(),hasConflict:false,reviewed:[],incremental:false,modulesScanned:1,epoch:1};break;
    case 'svn_diff':value={baseText:sources[fileName(args.path)]?.replace('orderCode.isBlank()','orderCode.isEmpty()')??'',workingText:sources[fileName(args.path)]??'',encoding:'UTF-8',eol:'LF',baseEmpty:false,baseSize:600,workingSize:784,editable:true};break;
    case 'nc_log_sources':value={home:fixtureRoot,configPath:'logger-config.properties',fromConfig:true,serverDir:'server',loggers:['nc-log','warningsql'].map(name=>({name,level:name==='warningsql'?'WARN':'ERROR',files:[{logger:name,name:name+'.log',path:fixtureRoot+'\\'+name+'.log',size:4200,mtimeMs:Date.now(),rotated:false}],newestMs:Date.now(),totalSize:4200})),logsRoot:fixtureRoot};break;
    case 'nc_log_query':case 'nc_log_search':await wait(450);value={entries:logs,scannedFiles:['nc-log.log','warningsql.log'],recordsScanned:128,truncatedFiles:0,stoppedEarly:false,elapsedMs:48,slowThresholdMs:1000};break;
    case 'nc_log_trace':await wait(650);value={callId:args.callId,entries:logs,scannedFiles:['nc-log.log','warningsql.log'],elapsedMs:32};break;
    case 'bmf_index_scan':value={entries:[metaEntry],roots:[fixtureRoot],warnings:[],elapsedMs:32,cached:0};break;
    case 'bmf_doc_detail':value=metaDetail;break;
    case 'bmf_validate':value=[];break;
    case 'build_all':case 'build_module':await wait(900);value={ok:true,durationMs:920,sourceCount:3,errorCount:0,warningCount:0,problems:[],jarCount:12,rounds:1,outDir:fixtureRoot+String.fromCharCode(92)+'classes',diagnostics:[],modules:[]};break;
    default:return {handled:false};
  }
  return {handled:true,value};
}
export function seedQualityWorkspace() {
  localStorage.setItem('ncforge-open-tabs',JSON.stringify({[fixtureRoot.toLowerCase()]:{tabs:[fixtureFile,fixtureRoot+String.fromCharCode(92)+'OrderRepository.java'],activePath:fixtureFile,splitPath:null}}));
  localStorage.setItem('ncforge.tree.packageView','0');
}
