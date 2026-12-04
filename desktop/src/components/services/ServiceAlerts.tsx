import { UNKNOWN_PROCESS_NAME, type ServerStatus } from "../../lib/server";
import { failureSummary, shortClassName, type HotswapStatus } from "../../lib/hotswap";
import { openLinkedDialog } from "../../lib/linkedDialog";
import { ServiceAlertNotice, useServiceAlertMemory } from "./ServiceAlertNotice";

/** 遮挡来源目录（去重、最多列两个）；来自 jar 或启动类加载器时后端给空串，不列。 */
function shadowSources(list: { source: string }[]): string {
  const uniq = [...new Set(list.map((s) => s.source).filter(Boolean))];
  if (uniq.length === 0) return "";
  const shown = uniq.slice(0, 2).join("、");
  return `（来自 ${shown}${uniq.length > 2 ? " 等" : ""}）`;
}

/**
 * 服务页的风险摘要与可收起详情；收起不表示问题已解决。
 *
 * 端口争用的判断（是不是 java、进程名读不读得到）全在这里做：
 * 调用处只需要知道「要不要结束它」。
 */
export function ServiceAlerts({
  status,
  busy,
  onKill,
  onNavigate,
  hotswap,
  onRestart,
  source = "middleware",
  clientRunning = false,
  workspaceRoot,
  clientRunId,
}: {
  status: ServerStatus | null;
  busy: boolean;
  onKill: () => void;
  onNavigate: (tab: string) => void;
  /** 热替换状态：stale 时出告警条，直到下次重启服务。 */
  hotswap?: HotswapStatus | null;
  /** 点「重启服务 / 重启客户端」：重启的是告警所属的那个 JVM。 */
  onRestart?: () => void;
  /** 当前看的是哪个来源页：端口占用、未选工程是中间件的事，客户端页只讲它自己的热替换。 */
  source?: "middleware" | "client";
  /** 客户端进程是否在运行（客户端页的过时告警只在它运行时讲）。 */
  clientRunning?: boolean;
  workspaceRoot?: string | null;
  clientRunId?: string | null;
}) {
  const isClientPage = source === "client";
  const owner = isClientPage ? null : (status?.portOwner ?? null);
  const conflict = !!owner && !status?.portOwnedBySelf;
  const ownerIsJava = !!owner && owner.name.toLowerCase().startsWith("java");
  // 读不到进程名时后端给的是占位值（Rust `server::UNKNOWN_PROCESS`，前端同名常量）。
  // 那不等于「不是 java」：早先这里一律落到「它不是 java 进程」，等于替用户
  // 下了一个我们并不知道的结论——而用户会据此去任务管理器里找一个「非 java」的进程。
  const ownerUnknown = !!owner && owner.name === UNKNOWN_PROCESS_NAME;
  // 只在服务运行中讲：停了之后下次启动加载的就是磁盘上的新产物
  // 过时报告是两个 JVM 合并后取较新的一条，只在它属于当前页的那个 JVM 时才讲
  const running = isClientPage ? clientRunning : status?.state === "running";
  const report = running && hotswap?.stale ? hotswap.staleReport : null;
  const stale = report && report.target === (isClientPage ? "client" : "server") ? report : null;
  const scope = JSON.stringify([workspaceRoot ?? status?.projectRoot ?? "", status?.ncHome ?? "", source]);
  const run = isClientPage ? clientRunId : status?.runId ?? status?.startedAtMs ?? status?.pid;
  const staleKey = stale ? JSON.stringify([scope, run, stale.atMs, stale.state, stale.code, stale.message, stale.shadowed]) : null;
  const portKey = conflict && owner ? JSON.stringify([scope, run, status?.port, owner.pid, owner.name]) : null;
  const missingProject = !isClientPage && !!status && !status.projectRoot;
  const projectKey = missingProject ? JSON.stringify([scope, run, "missing-project"]) : null;
  useServiceAlertMemory([
    { scope: scope + ":stale", eventKey: staleKey, known: !!status && (!running || !!hotswap) },
    { scope: scope + ":port", eventKey: portKey, known: !!status },
    { scope: scope + ":project", eventKey: projectKey, known: !!status },
  ]);

  return (
    <>
      {stale && (
        <ServiceAlertNotice key={staleKey} scope={scope + ":stale"} eventKey={staleKey!}
          title={(isClientPage ? "客户端" : "") + "运行中的代码不是最新"}
          icon={stale.state === "failed" ? "alertTriangle" : "info"} warning={stale.state !== "failed"}
          actions={<>
            {stale.state !== "failed" && <button type="button" className="sv-btn" onClick={() => openLinkedDialog("chain")}>工程关联</button>}
            {onRestart && <button type="button" className="sv-btn sv-btn-primary" disabled={busy} onClick={onRestart}>
              {stale.target === "client" ? "重启客户端" : "重启服务"}
            </button>}
          </>}>
            {stale.state === "failed" ? (
              <>
                {stale.target === "client" ? "客户端里" : ""}运行中的代码<b>不是最新</b>。{new Date(stale.atMs).toLocaleTimeString()} 那次热替换失败：{failureSummary(stale)}；本批改动没进 JVM{stale.target === "client" ? "，重启客户端后生效" : ""}。
              </>
            ) : (
              <>
                <b>{stale.shadowed.map((s) => shortClassName(s.name)).join("、")}</b> 被 classpath 前面的同名类遮挡{shadowSources(stale.shadowed)}，改动暂时不会生效{stale.redefined.length > 0 ? `；其余 ${stale.redefined.length} 个类已替换` : ""}。如果遮挡它的是工程的 out/ 旧产物目录，重启{stale.target === "client" ? "客户端" : "服务"}后工作台编出的产物会排到它前面、就能生效；重启后仍被遮挡，再到工程关联里调整顺序或删掉那份同名类。
              </>
            )}
        </ServiceAlertNotice>
      )}
      {conflict && owner && (
        <ServiceAlertNotice key={portKey} scope={scope + ":port"} eventKey={portKey!}
          title={"端口 " + status?.port + " 被 " + owner.name + "（PID " + owner.pid + "）占用"} icon="alertTriangle"
          actions={(ownerIsJava || ownerUnknown) && <button type="button" className="sv-btn sv-btn-danger" disabled={busy} onClick={onKill}>结束该进程</button>}>
            {ownerIsJava
              ? "可能是上次没停干净的 NC 中间件。请确认该进程可以安全结束。"
              : ownerUnknown
                ? "读不到它的进程名，暂时无法判断是否是 Java。请先按 PID 在任务管理器里确认。"
                : "它不是 Java 进程，本工具不会替你结束它。请在任务管理器中确认占用来源。"}
        </ServiceAlertNotice>
      )}

      {missingProject && (
        <ServiceAlertNotice key={projectKey} scope={scope + ":project"} eventKey={projectKey!}
          title="未选工程：代码改动不会生效" icon="info" warning
          actions={<button type="button" className="sv-btn" onClick={() => onNavigate("files")}>去选工程</button>}>
            还没选工程目录：服务能起来，但你改的代码<b>不会生效</b>（用的全是 NC home 里的 jar）。
        </ServiceAlertNotice>
      )}
    </>
  );
}
