import { servicePollInterval } from "../../lib/servicePolling";
import { useCallback, useEffect, useMemo, useState } from "react";
import { DockRegion } from "../workspace/WorkbenchDock";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import "../../services.css";
import "../../service-console.css";
import { Icon } from "../ui/icon";
import { ServiceActionsBar } from "../services/ServiceActionsBar";
import { toast } from "../ui/toast";
import { ServiceRunToolbar } from "../services/ServiceRunToolbar";
import { ServiceLogSection } from "../services/ServiceLogSection";
import { ServiceConfig } from "../services/ServiceConfig";
import { CommandLineDialog } from "../services/CommandLineDialog";
import { PortDialog } from "../services/PortDialog";
import { ServiceConfirms } from "../services/ServiceConfirms";
import { ServiceAlerts } from "../services/ServiceAlerts";
import { MetaDeployCard } from "../services/MetaDeployCard";
import { ServiceDetails } from "../services/ServiceDetails";
import { ServiceDrawerPanel, type ServiceDrawer } from "../services/ServiceDrawerPanel";
import { ServiceConsoleTabs, consoleRunKey, consoleTabId, parseConsoleRunKey, type ConsoleRun } from "../services/ServiceConsoleTabs";
import { LaunchConfigPicker } from "../services/LaunchConfigPicker";
import { LaunchProjectPicker } from "../services/LaunchProjectPicker";
import { LaunchExtraFields } from "../services/LaunchExtraFields";
import { sameSet } from "../services/HotwebsField";
import { DevelopmentFlowProgress } from "../services/DevelopmentFlowProgress";
import { useDevelopmentFlow } from "../../hooks/useDevelopmentFlow";
import { useSelectedLaunchConfig, useMiddlewareLaunch } from "../../hooks/useLaunchConfigs";
import { useLaunchEdit } from "../../hooks/useLaunchEdit";
import { cancelDevelopmentFlow } from "../../lib/developmentFlowSession";
import { useServiceCommands } from "../../hooks/useServiceCommands";
import { useClientService } from "../../hooks/useClientService";
import { useCommandPreview } from "../../hooks/useCommandPreview";
import { useAppHidden } from "../../lib/appVisibility";
import { useWorkspaceSelector } from "../../lib/workspaceSession";
import { errorToast } from "../../lib/errorToast";
import { attachDebugger, detachDebugger, useDebugSnapshot } from "../../lib/debugSession";
import { writeDebugModePref } from "../../lib/debugKeys";
import { serviceNames, type ServiceSource } from "../../lib/servicePresentation";
import { hotwebsProbe, ncHomeProbe, serverCommandLine, serverRevealLog, serverStatus, type LaunchPreview, type ServerState, type ServerStatus } from "../../lib/server";
import { clientOverridesOf, snapshotHeapOverride, type LaunchConfig } from "../../lib/launchConfigs";
import { setDebugManual } from "../../lib/debugModeSession";
import { HOTSWAP_STATUS_KEY, hotswapStatus } from "../../lib/hotswap";
import { SERVICE_RESTART_EVENT, takeServiceRestartRequest } from "../../lib/servicePanel";

import { serviceLogTail } from "../../lib/serviceConsoleApi";

interface PanelUi {
  source: ServiceSource;
  /** 看的是上一次运行的归档日志（`*.log.1`），不是仍在运行的对象。 */
  previous: boolean;
  drawer: ServiceDrawer | null;
  confirm: { kind: "stop" | "kill" | "restart"; source: ServiceSource } | null;
  portOpen: boolean;
}
/** 归档存在性：后端只在启动时把已存在的 `*.log` 轮转成 `*.log.1`，所以第一次启动前一定没有。
 *  跑一次尾部读取来定，比「有 runId 就显示上次页签」准确——首次启动也有 runId 但没有归档。 */
const hasArchive = (target: ServiceSource) => serviceLogTail(target, true).then(() => true, () => false);

/** 服务选择、生命周期操作与日志共享当前对象；其余信息在按需详情中展示。 */
export function ServicesTab({ onNavigate }: { onNavigate: (tab: string) => void }) {
  const appHidden = useAppHidden();
  const queryClient = useQueryClient();
  const panelOpen = useWorkspaceSelector(s => s.panelOpen);
  const panelTab = useWorkspaceSelector(s => s.panelTab);
  const svcVisible = panelOpen && panelTab === "svc";
  const [ui, setUi] = useState<PanelUi>({ source: "middleware", previous: false, drawer: null, confirm: null, portOpen: false });
  const middlewarePreview = useCommandPreview<LaunchPreview>();
  const changeUi = useCallback((patch: Partial<PanelUi>) => setUi(old => ({ ...old, ...patch })), []);
  const [generation, setGeneration] = useState(0);
  const bumpGeneration = useCallback(() => setGeneration(g => g + 1), []);
  // 选中的启动配置 → 本次启动的覆盖值（undefined = 默认，不覆盖任何参数）。
  // 必须在 useClientService 之前读：客户端的调试开关也要按它解析。
  const clientConfig = useSelectedLaunchConfig("client");
  // 客户端本次的启动工程 / 启动前编译：临时编辑 > 选中配置 > 默认。
  const clientEdit = useLaunchEdit("client", clientConfig);
  const clientOverrides = {
    ...(clientOverridesOf(clientConfig) ?? {}),
    projectRoot: clientEdit.projectRoot,
    compileBeforeStart: clientEdit.compileBeforeStart,
  };
  // 中间件的选中配置：「保存为配置」的堆快照要取它的覆盖值（见 snapshotHeapOverride），
  // 不取服务状态里的生效堆——那会把全局默认固化成显式覆盖。
  const middlewareConfig = useSelectedLaunchConfig("middleware");
  // 中间件本次的启动工程 / 追加 -D / 启动前编译（选择器要拿它做受控值）
  const middlewareEdit = useLaunchEdit("middleware", middlewareConfig);
  // 中间件的生效调试开关与覆盖值：与任务链重启共用同一份解析（useMiddlewareLaunch）。
  // 当场解析、不同步进 state——旧实现在「选中配置」那一刻同步，切 tab 回来 state
  // 重置为偏好值而下拉还显示着「调试」配置，启动就不带 JDWP；删除选中项时也漏同步。
  const middlewareLaunch = useMiddlewareLaunch();
  const middlewareOverrides = middlewareLaunch.overrides;
  const debugMode = middlewareLaunch.debug;
  const debug = useDebugSnapshot();
  const pollInterval = useMemo(servicePollInterval, []);
  const query = useQuery({ queryKey: ["server-status"], queryFn: serverStatus, refetchInterval: appHidden || !svcVisible ? false : pollInterval, retry: false });
  const { data: status, refetch, isError, error } = query;
  const patchState = useCallback((next: ServerState) => {
    queryClient.setQueryData<ServerStatus>(["server-status"], old => old ? { ...old, state: next } : old);
  }, [queryClient]);
  const clearConfirm = useCallback(() => changeUi({ confirm: null }), [changeUi]);
  // 热替换状态按本次运行取：换了 runId 就是新 JVM，旧的过时标记自然作废。
  const client = useClientService({ visible: svcVisible, appHidden, selectedConfig: clientConfig });
  // 两个 JVM 任一在跑就要查：客户端页的过时告警也读这份状态；换了任一边的 runId 都当新一次运行
  const anyRunning = status?.state === "running" || client.status?.state === "running";
  const hotswap = useQuery({ queryKey: [...HOTSWAP_STATUS_KEY, status?.runId ?? "", client.status?.runId ?? ""], queryFn: hotswapStatus, enabled: anyRunning, retry: false }).data ?? null;
  const askRestart = useCallback((source: ServiceSource = "middleware") => changeUi({ source, previous: false, confirm: { kind: "restart", source } }), [changeUi]);
  // 状态栏 / 热替换失败 toast 上的「重启服务 / 重启客户端」：面板可能刚被打开才挂载，挂载时也取一次
  useEffect(() => {
    const take = () => { const target = takeServiceRestartRequest(); if (target) askRestart(target); };
    take();
    window.addEventListener(SERVICE_RESTART_EVENT, take);
    return () => window.removeEventListener(SERVICE_RESTART_EVENT, take);
  }, [askRestart]);
  const commands = useServiceCommands({ debugMode, refetch, patchState, onGeneration: bumpGeneration, onClearConfirm: clearConfirm });
  const flow = useDevelopmentFlow();
  // 「保存为配置」要存当前真实的**覆盖关系**：堆取选中配置自身的覆盖值（没选中 = 跟随
  // 全局，存 null；存生效值会把全局默认固化，以后默认调整配置不跟着走——P2-3），
  // web 应用取探针的生效名单，与默认名单一致时存 null（同款规则，见 HotwebsField）。
  // 查询 key 与 ServiceConfig 完全相同，共用缓存不额外 IPC。
  const ncHome = useQuery({ queryKey: ["nc-home"], queryFn: () => ncHomeProbe(), staleTime: 30_000, retry: false });
  const hotwebs = useQuery({ queryKey: ["hotwebs"], queryFn: hotwebsProbe, enabled: !!ncHome.data, staleTime: 30_000, retry: false });
  const middlewareSnapshot: LaunchConfig = {
    id: "", name: "",
    target: {
      kind: "middleware",
      heapMb: snapshotHeapOverride(middlewareConfig),
      hotwebs: hotwebs.data ? (sameSet(hotwebs.data.active, hotwebs.data.default) ? null : hotwebs.data.active) : null,
      debug: debugMode,
      // 「保存为配置」存的是**这一把真会怎么起**：工程与 -D 取选择器的生效值
      projectRoot: middlewareEdit.projectRoot,
      vmExtra: middlewareEdit.vmExtra,
      compileBeforeStart: middlewareEdit.compileBeforeStart,
    },
  };
  const clientSnapshot: LaunchConfig = {
    id: "", name: "",
    target: {
      kind: "client",
      heapMb: snapshotHeapOverride(clientConfig),
      debug: client.debugMode,
      projectRoot: clientEdit.projectRoot,
      compileBeforeStart: clientEdit.compileBeforeStart,
    },
  };
  const selected = ui.source === "client" ? client.status : status ?? null;
  const selectedFailed = ui.source === "client" ? client.isError : isError;
  const selectedBusy = ui.source === "client" ? client.busy : commands.busy;
  const selectedError = ui.source === "client" ? client.error : error;
  const selectedDebug = debug.targets[ui.source === "client" ? "client" : "server"];
  const launchElapsed = selected?.launchStartedAtMs ? Math.max(0, Date.now() - selected.launchStartedAtMs) : selected?.uptimeMs;

  // console 页签：「本次运行」恒在；「上次运行」只在归档真的存在时出现——先摆一个永远是
  // 空态的页签只是噪音，而且会让人以为归档丢了。按 runId 做 key：换了新一次运行才重探。
  const archiveMiddleware = useQuery({ queryKey: ["log-archive", "middleware", status?.runId ?? "-"], queryFn: () => hasArchive("middleware"), enabled: !!status?.runId, staleTime: Infinity, retry: false });
  const archiveClient = useQuery({ queryKey: ["log-archive", "client", client.status?.runId ?? "-"], queryFn: () => hasArchive("client"), enabled: !!client.status?.runId, staleTime: Infinity, retry: false });
  const runs = useMemo<ConsoleRun[]>(() => {
    const list: ConsoleRun[] = [{ source: "middleware", previous: false }];
    if (archiveMiddleware.data) list.push({ source: "middleware", previous: true });
    list.push({ source: "client", previous: false });
    if (archiveClient.data) list.push({ source: "client", previous: true });
    return list;
  }, [archiveMiddleware.data, archiveClient.data]);
  const activeConsole = consoleRunKey(ui.source, ui.previous);
  // 归档被清掉后仍停在「上次」页签会看到空面板：回到本次运行，别让用户以为服务没了。
  useEffect(() => {
    if (ui.previous && !runs.some(run => run.source === ui.source && run.previous)) changeUi({ previous: false });
  }, [runs, ui.previous, ui.source, changeUi]);

  const attachDebug = (detach: boolean) => {
    const target = ui.source === "client" ? "client" : "server";
    void (detach ? detachDebugger(target) : attachDebugger(target)).then(() => toast(`${serviceNames[ui.source]}调试已${detach ? "断开" : "附加"}`, "success")).catch(e => errorToast(`${detach ? "断开" : "附加"}调试器`, e));
  };
  const showCommandLine = async () => {
    if (ui.source === "client") { await client.showCommandLine(clientOverrides); return; }
    await middlewarePreview.load(() => serverCommandLine(middlewareOverrides), "生成启动命令行");
  };
  const revealLog = (previous = false) => { void serverRevealLog(previous).catch(e => errorToast("打开日志位置", e)); };
  const requestStop = () => {
    if (flow.running) void cancelDevelopmentFlow().catch(e => errorToast("取消开发流程", e));
    // 准备期间直接取消；已有运行进程的停止保留对象明确的确认。
    if (selectedBusy === "start" || selectedBusy === "restart" || selected?.state === "starting") { void (ui.source === "client" ? client.stop() : commands.stop()); return; }
    changeUi({ confirm: { kind: "stop", source: ui.source } });
  };
  const confirmAction = (kind: "stop" | "restart") => {
    const target = ui.confirm?.source;
    clearConfirm();
    if (target === "client") void (kind === "stop" ? client.stop() : client.restart(clientOverrides));
    else void (kind === "stop" ? commands.stop() : commands.restart(middlewareOverrides));
  };
  const tools = <ServiceActionsBar configOpen={ui.drawer === "config"} onToggleConfig={() => changeUi({ drawer: "config" })}
    previewing={ui.source === "client" ? client.previewing : middlewarePreview.previewing} onCommandLine={() => void showCommandLine()}
    onRevealLog={ui.source === "client" ? client.revealLog : revealLog} known={!!selected && !selectedFailed} failed={selectedFailed}
    onRetryStatus={() => void (ui.source === "client" ? client.refetch() : refetch())}
    onDetails={() => changeUi({ drawer: "details" })} onDeploy={() => changeUi({ drawer: "deploy" })} />;
  const toolbarProps = { status: ui.previous ? null : selected, busy: ui.previous ? null : selectedBusy, failed: ui.previous ? false : selectedFailed,
    debugMode: ui.source === "client" ? client.debugMode : debugMode,
    readonly: ui.previous,
    onStart: (forceDebug?: boolean) => {
      if (ui.source === "client") void client.start(forceDebug, clientOverrides);
      else {
        // 工具栏的「调试启动」是用户当场的明确选择：记本次会话覆盖并落偏好
        if (forceDebug !== undefined) { setDebugManual("middleware", middlewareLaunch.selectionKey, forceDebug); writeDebugModePref(forceDebug); }
        void commands.start(forceDebug, middlewareOverrides);
      }
    }, onStop: requestStop, onRestart: () => changeUi({ confirm: { kind: "restart", source: ui.source } }),
    onRetry: () => void (ui.source === "client" ? client.refetch() : refetch()), debugAttached: selectedDebug.state === "attached", debugBusy: selectedDebug.busy !== null,
    onAttachDebug: () => attachDebug(false), onDetachDebug: () => attachDebug(true), workflowBusy: flow.running, tools };
  const drawerTitle = ui.drawer === "details" ? `${serviceNames[ui.source]} · 运行详情` : ui.drawer === "config" ? "中间件与客户端 · 启动设置" : "元数据投送";
  // 停止原因只在异常退出时占一条横幅；正常停止（exitCode 0）的摘要进 console 页签的 title。
  const failedExit = !selectedFailed && !ui.previous && selected?.state === "stopped" && !!selected.reason && !!selected.exitCode;
  return <>
    <DockRegion region="bottom"><div className="sc-panel">
      {/* Console 页签 + 服务动作合成一行：页签取代了原来工具条里的「中间件/客户端」两个按钮，
          也取代了日志底栏里的「本次/上次」下拉。 */}
      <ServiceRunToolbar {...toolbarProps} elapsedMs={ui.previous ? null : launchElapsed} source={ui.source} marker={ui.source === "middleware" && status?.state === "running" && hotswap?.stale ? <span className="sc-status-badge" data-tone="warn" title="有改动没能热替换进去；重启服务后清除">代码不是最新</span> : null}
        navigator={<ServiceConsoleTabs runs={runs} active={activeConsole} onActive={key => { const next = parseConsoleRunKey(key); middlewarePreview.close(); changeUi({ source: next.source, previous: next.previous, drawer: null }); }}
          middleware={{ status: status ?? null, busy: commands.busy, failed: isError }} client={{ status: client.status, busy: client.busy, failed: client.isError }} />} />
      <section className="sc-console" id="sc-service-console" role="tabpanel" aria-labelledby={consoleTabId(ui.source, ui.previous)}>
        <DevelopmentFlowProgress />
        {!ui.previous && selectedFailed && <div className="sc-feedback" data-tone="warn"><Icon name="alertTriangle" size={16} /><span title={String(selectedError)}>读取服务状态失败，当前运行状态未知。请重试或查看日志。</span><button type="button" className="sv-btn" onClick={toolbarProps.onRetry}>重试</button></div>}
        {/* 启动中不再单独占一条横幅：文案就是工具行里的 launchPhase，耗时并进工具行。 */}
        {failedExit && <div className="sc-feedback" data-tone="bad"><Icon name="info" size={16} /><span>{selected!.reason}{` · 退出码 ${selected!.exitCode}`}</span></div>}
        {!ui.previous && <ServiceAlerts workspaceRoot={middlewareEdit.sessionRoot} clientRunId={client.status?.runId} source={ui.source} clientRunning={client.status?.state === "running"} status={isError ? null : status ?? null} busy={(ui.source === "client" ? client.busy !== null : commands.busy !== null) || isError} onKill={() => changeUi({ confirm: { kind: "kill", source: "middleware" } })} onNavigate={onNavigate} hotswap={hotswap} onRestart={() => askRestart(ui.source)} />}
        <ServiceLogSection source={ui.source} previous={ui.previous} appHidden={appHidden} middleware={{ active: !status || status.state === "running" || status.state === "starting", generation, runId: status?.runId, visible: svcVisible, projectRoot: status?.projectRoot, logPath: status?.logPath ?? "", logSize: status?.logSize ?? 0, onCleared: () => void refetch() }}
          client={{ active: !client.status || client.status.state === "running" || client.status.state === "starting", generation: client.generation, runId: client.status?.runId, visible: svcVisible, projectRoot: client.status?.projectRoot, logPath: client.status?.logPath ?? "", logSize: client.status?.logSize ?? 0, onCleared: () => void client.refetch() }} />
      </section>
      {ui.drawer && <ServiceDrawerPanel title={drawerTitle} onClose={() => changeUi({ drawer: null })}>
        {ui.drawer === "details" && <ServiceDetails source={ui.source} status={selected} failed={selectedFailed} onCommandLine={() => void showCommandLine()} onEditPort={() => changeUi({ portOpen: true })} />}
        {ui.drawer === "config" && <><div className="sc-start-options"><label><input type="checkbox" checked={debugMode} onChange={e => { setDebugManual("middleware", middlewareLaunch.selectionKey, e.target.checked); writeDebugModePref(e.target.checked); }} />中间件下次启动带调试</label><label><input type="checkbox" checked={client.debugMode} onChange={client.toggleDebugMode} />客户端下次启动带调试</label></div><h3>启动配置</h3>
          {/* 每个目标一组：配置下拉 → 启动工程（Eclipse 的 Project 字段）→ 额外参数。
              两个目标各自独立选工程，与 Eclipse 里 `pm_Server` + `EyePortal_JStarter` 并存一致。 */}
          <LaunchConfigPicker kind="middleware" label="中间件" snapshot={middlewareSnapshot} />
          <LaunchProjectPicker label="启动工程" value={middlewareEdit.projectRoot} sessionRoot={middlewareEdit.sessionRoot} onChange={(root) => middlewareEdit.edit({ projectRoot: root })} />
          <LaunchExtraFields kind="middleware" vmExtra={middlewareEdit.vmExtra} compileBeforeStart={middlewareEdit.compileBeforeStart} onChange={(patch) => middlewareEdit.edit(patch)} />
          <LaunchConfigPicker kind="client" label="客户端" snapshot={clientSnapshot} />
          <LaunchProjectPicker label="启动工程" value={clientEdit.projectRoot} sessionRoot={clientEdit.sessionRoot} onChange={(root) => clientEdit.edit({ projectRoot: root })} />
          <LaunchExtraFields kind="client" vmExtra={[]} compileBeforeStart={clientEdit.compileBeforeStart} onChange={(patch) => clientEdit.edit(patch)} /><ServiceConfig status={status ?? null} running={!status || status.state !== "stopped"} clientStatus={client.status} clientRunning={!client.status || client.status.state !== "stopped"} onRefetch={() => void refetch()} onRefetchClient={() => void client.refetch()} /></>}
        {ui.drawer === "deploy" && <MetaDeployCard defaultOpen />}
      </ServiceDrawerPanel>}
    </div></DockRegion>
    <ServiceConfirms confirm={ui.confirm?.kind ?? null} target={ui.confirm?.source} port={status?.port ?? 80} ownerName={status?.portOwner?.name} ownerPid={status?.portOwner?.pid} onCancel={clearConfirm} onConfirmStop={() => confirmAction("stop")} onConfirmRestart={() => confirmAction("restart")} onConfirmKill={() => void commands.killOwner()} />
    <CommandLineDialog preview={middlewarePreview.preview} onClose={middlewarePreview.close} />
    <CommandLineDialog preview={client.preview} onClose={client.closePreview} kind="client" />
    <PortDialog open={ui.portOpen} currentPort={status?.port ?? 80} onClose={() => changeUi({ portOpen: false })} onApplied={() => void refetch()} />
  </>;
}
