import { useRef } from "react";
import { Icon } from "../ui/icon";
import { serviceNames, servicePresentation, type ServiceBusy, type ServiceSource, type ServiceStatus } from "../../lib/servicePresentation";

export interface ConsoleRun {
  source: ServiceSource;
  previous: boolean;
}

export const consoleRunKey = (source: ServiceSource, previous: boolean) => `${source}:${previous ? "previous" : "current"}`;
export const parseConsoleRunKey = (key: string): ConsoleRun => {
  const [source, view] = key.split(":");
  return { source: source === "client" ? "client" : "middleware", previous: view === "previous" };
};
export const consoleTabId = (source: ServiceSource, previous: boolean) => `sc-service-${source}${previous ? "-previous" : ""}`;

interface Props {
  runs: ConsoleRun[];
  active: string;
  onActive: (key: string) => void;
  middleware: { status: ServiceStatus | null; busy: ServiceBusy; failed: boolean };
  client: { status: ServiceStatus | null; busy: ServiceBusy; failed: boolean };
}

/**
 * Console 页签：本次 / 上次运行 × 中间件 / 客户端。
 *
 * 之前「看哪一份日志」是工具条里的两个按钮、「看本次还是上次」是日志底栏里的
 * 一个 `<select>`，两处各占一行却都在挤压正文。合成页签后只有一个入口，
 * 底栏只剩行数与文件信息。
 *
 * 页签上不写状态文案（四个都写会占掉半行宽），只用左侧色点表示，完整状态进 title。
 */
export function ServiceConsoleTabs({ runs, active, onActive, middleware, client }: Props) {
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const pick = (index: number) => {
    const run = runs[(index + runs.length) % runs.length];
    if (!run) return;
    const key = consoleRunKey(run.source, run.previous);
    onActive(key);
    buttons.current.get(key)?.focus();
  };
  return <div className="sc-services">
    <div className="sc-console-tabs" role="tablist" aria-label="服务控制台" aria-orientation="horizontal" onKeyDown={event => {
      if (event.nativeEvent.isComposing || !runs.length) return;
      const index = runs.findIndex(run => consoleRunKey(run.source, run.previous) === active);
      const step = ["ArrowUp", "ArrowLeft"].includes(event.key) ? -1 : ["ArrowDown", "ArrowRight"].includes(event.key) ? 1 : 0;
      if (step) { event.preventDefault(); pick(index + step); return; }
      if (event.key === "Home") { event.preventDefault(); pick(0); return; }
      if (event.key === "End") { event.preventDefault(); pick(runs.length - 1); }
    }}>
      {runs.map(run => {
        const key = consoleRunKey(run.source, run.previous);
        const item = run.source === "middleware" ? middleware : client;
        const view = servicePresentation(run.source, item.status, item.failed, item.busy);
        const title = `${serviceNames[run.source]}${run.previous ? " · 上次运行" : ""} · ${view.label}${run.previous ? "" : ` · ${run.source === "client" ? "连接 " : ""}${view.endpoint}`}`;
        return <button key={key} ref={node => { if (node) buttons.current.set(key, node); else buttons.current.delete(key); }}
          id={consoleTabId(run.source, run.previous)} type="button" role="tab" aria-selected={active === key}
          aria-controls="sc-service-console" tabIndex={active === key ? 0 : -1} title={title}
          onClick={() => onActive(key)}>
          <span className="sc-console-tab-dot" data-tone={view.tone} aria-hidden="true" />
          <Icon name={run.source === "middleware" ? "server" : "monitor"} size={16} />
          <strong>{serviceNames[run.source]}</strong>
          {run.previous && <span className="sc-console-tab-tag">上次</span>}
        </button>;
      })}
    </div>
  </div>;
}
