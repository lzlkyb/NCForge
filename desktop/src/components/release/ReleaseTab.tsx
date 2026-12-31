import { useEffect, useRef, useState } from "react";
import { DockRegion } from "../workspace/WorkbenchDock";
import { Icon } from "../ui/icon";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { useReleaseEnvs } from "../../hooks/useReleaseEnvs";
import { useReleaseWait } from "../../hooks/useReleaseWait";
import { useReleaseDrop } from "../../hooks/useReleaseDrop";
import { useReleaseDraft } from "../../hooks/useReleaseDraft";
import { takeReleasePackage } from "../../lib/releaseJump";
import { releaseErrorText, type ReleaseEnvs } from "../../lib/release";
import { useViewActive } from "../../lib/viewActivity";
import { requestSettingsSection } from "../../lib/settingsJump";
import { baseName } from "../../lib/workspace";
import { toast } from "../ui/toast";
import { ReleaseWaitBanner } from "./ReleaseWaitBanner";
import { ReleaseRestartDialog } from "./ReleaseRestartDialog";
import { ReleaseHistory, type RecordFilter } from "./ReleaseHistory";
import { ReleaseStart, Steps } from "./ReleaseStart";
import { ReleaseForm } from "./ReleaseForm";
import { ReleaseReview, ReleaseResults } from "./ReleaseResults";
import { useLaunch } from "../../hooks/useLaunch";
import { fromResults, type LaunchFile } from "../../lib/launch";
import { openFtpSettings } from "../../lib/ftp";
import { LaunchForm } from "./LaunchForm";
import { LaunchHistory } from "./LaunchHistory";
import { LaunchDirectory } from "./LaunchDirectory";
import "../../patch.css";
import "../../release.css";
import "./releaseWorkbench.css";
import "./launch.css";

type Page = (RecordFilter & { mode?: "launch" | "directory" | "files" }) | null;

function settings() {
  requestSettingsSection("测试发版环境");
  window.dispatchEvent(new CustomEvent("ncforge-navigate", { detail: "settings" }));
}
function Toolbar({
  history,
  change,
  clear,
  disabled,
  config,
}: {
  config: ReleaseEnvs;
  history: Page;
  change: (filter: Page) => void;
  clear?: () => void;
  disabled: boolean;
}) {
  const [menu, setMenu] = useState(false);
  const [restart, setRestart] = useState(false);
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const outside = (e: PointerEvent) => {
      if (!host.current?.contains(e.target as Node)) setMenu(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
    };
  }, [menu]);
  return (
    <header className="rw-bar">
      <div className="rw-tabs">
        <button className={!history ? "on" : ""} aria-pressed={!history} onClick={() => change(null)}>
          测试发版
        </button>
        <button className={history?.mode ? "on" : ""} aria-pressed={!!history?.mode} onClick={() => change({ mode: "launch" })}>
          上线提交
        </button>
        <button className={history && !history.mode ? "on" : ""} aria-pressed={!!history && !history.mode} onClick={() => change({})}>
          发版记录
        </button>
      </div>
      <Button variant="ghost" title="上线目录" aria-label="上线目录" onClick={() => change({ mode: "directory" })}>
        <Icon name="folder" /><span>上线目录</span>
      </Button>
      <Button variant="ghost" size="icon" title="发版环境设置" onClick={history?.mode ? openFtpSettings : settings} aria-label="发版环境设置">
        <Icon name="settings" />
      </Button>
      {!history && !!config.envs.length && <div ref={host} className="rw-menu">
        <Button
          variant="ghost"
          size="icon"
          disabled={disabled}
          aria-expanded={menu}
          aria-label="更多操作"
          onClick={() => setMenu(!menu)}
        >
          <Icon name="more" size={20} />
        </Button>
        {menu && (
          <div>
            <Button
              variant="ghost"
              disabled={disabled}
              onClick={() => {
                setMenu(false);
                setRestart(true);
              }}
            >
              <Icon name="power" />
              单独重启测试环境
            </Button>
            {clear && (
              <Button variant="ghost" disabled={disabled} onClick={() => { setMenu(false); clear(); }}>
                <Icon name="trash" />
                清空补丁包
              </Button>
            )}
          </div>
        )}
      </div>}
      {restart && <ReleaseRestartDialog envs={config.envs} onClose={() => setRestart(false)} />}
    </header>
  );
}
function Workbench({ config }: { config: ReleaseEnvs }) {
  const active = useViewActive();
  const [history, change] = useState<Page>(null);
  const launch = useLaunch(!!history);
  const pickLaunch = launch.pick;
  const bring = (files: LaunchFile[]) => {
    launch.add(files);
    change({ mode: "launch" });
  };
  const [review, setReview] = useState(false);
  const [incoming, setIncoming] = useState<ReturnType<typeof takeReleasePackage>>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const draft = useReleaseDraft(config);
  const { rows, busy, picking, results, reset } = draft;
  const hasRows = rows.length > 0;
  const hover = useReleaseDrop(scroll, active && !!config.envs.length && !history && !results && !review && !incoming && !busy && !picking, draft.add);
  const wait = useReleaseWait();
  useEffect(() => {
    if (!active) {
      setReview(false);
      return;
    }
    const incomingPackage = takeReleasePackage();
    if (!incomingPackage) return;
    const { path, description } = incomingPackage;
    if (incomingPackage.launch) {
      change({ mode: "launch" });
      void pickLaunch([path], description);
      return;
    }
    change(null);
    if (busy || picking) {
      toast("当前发版正在处理，请完成后再添加补丁包。", "info");
      return;
    }
    if (hasRows && !results) setIncoming(incomingPackage);
    else reset(path, description);
  }, [active, hasRows, results, busy, picking, reset, pickLaunch]);
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [history, hasRows, results, launch.receipt, launch.error]);
  const ask = () => setReview(true);
  return (
    <>
      <Toolbar
        config={config}
        history={history}
        change={page => {
          if (launch.progress) return toast("正在处理上线补丁，请稍候。", "info");
          change(page);
        }}
        disabled={busy || picking}
        clear={hasRows && !history && !results ? reset : undefined}
      />
      <ReleaseWaitBanner wait={wait.wait} onDismiss={wait.dismiss} onCancel={wait.cancel} />
      <div ref={scroll} className="rw-scroll">
        {history?.mode === "launch" ? (
          <LaunchForm launch={launch} user={config.envs[0]?.user ?? ""} more={() => change({ submitted: true })} directory={() => change({ mode: "directory" })} />
        ) : history?.mode ? (
          <LaunchDirectory launch={launch} files={history.mode === "files"} go={mode => change({ mode })} />
        ) : history ? (
          <LaunchHistory launch={launch} envs={config.envs} initial={history} bring={bring} />
        ) : !config.envs.length ? (
          <div className="rw-empty">
            <Icon name="server" size={24} />
            <h2>先添加一个测试发版环境</h2>
            <p>配置服务器后，即可提交补丁包并查看发版进度。</p>
            <Button onClick={settings}><Icon name="plus" />配置发版环境</Button>
          </div>
        ) : (
          <main className="rw-main">
            <Steps issue={!!results?.some((r) => !r.ok)} at={results ? 3 : busy || review ? 2 : hasRows ? 1 : 0} />
            {results ? (
              <ReleaseResults draft={draft} promote={() => bring(fromResults(results))} view={(env) => change({ env })} review={ask} />
            ) : hasRows ? (
              <ReleaseForm draft={draft} envs={config.envs} hover={hover} review={ask} />
            ) : (
              <>
                {draft.error && (
                  <p className="rw-error" role="alert">
                    {draft.error}
                  </p>
                )}
                <ReleaseStart hover={hover} picking={picking} pick={() => void draft.pick()} />
                <ReleaseHistory envs={config.envs} view={change} />
              </>
            )}
          </main>
        )}
      </div>
      {active && review && <ReleaseReview draft={draft} close={() => setReview(false)} />}
      {active && incoming && (
        <ConfirmDialog
          title="用新补丁包替换当前草稿？"
          description={baseName(incoming.path)}
          confirmLabel="替换草稿"
          cancelLabel="保留原草稿"
          onCancel={() => setIncoming(null)}
          onConfirm={() => {
            reset(incoming.path, incoming.description);
            setIncoming(null);
          }}
        />
      )}
    </>
  );
}
export default function ReleaseTab() {
  const { data, error, refetch } = useReleaseEnvs();
  return (
    <DockRegion region="document">
      <div className="rw-page">
        {data ? (
          <Workbench config={data} />
        ) : error ? (
          <div className="rw-empty" role="alert">
            <p>{releaseErrorText(error)}</p>
            <Button onClick={() => void refetch()}>重试</Button>
          </div>
        ) : (
          <div className="rw-empty">正在加载发版环境…</div>
        )}
      </div>
    </DockRegion>
  );
}
