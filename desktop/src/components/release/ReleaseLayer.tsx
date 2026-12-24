import "../../release.css";
import { ReleaseWaitBanner } from "./ReleaseWaitBanner";
import { ReleaseSubmitDialog } from "./ReleaseSubmitDialog";
import { ReleaseRecentPanel } from "./ReleaseRecentPanel";
import type { ReleaseConnector } from "../../hooks/useReleaseConnector";
import { pickFile } from "../../lib/filePicker";
import { errorToast } from "../../lib/errorToast";

/** 补丁页顶部：重启等待横幅 + 提交发版对话框。 */
export function ReleaseLayer({ release, onShowRecent }: { release: ReleaseConnector; onShowRecent: () => void }) {
  const { envs, wait, submitZip, setSubmitZip } = release;
  return <>
    <ReleaseWaitBanner wait={wait.wait} onCancel={wait.cancel} onDismiss={wait.dismiss} />
    {envs && submitZip && <ReleaseSubmitDialog key={submitZip} zipPath={submitZip} envs={envs} onClose={() => setSubmitZip(null)}
      onShowRecent={(envId) => {
        release.setRecentEnv(envId);
        setSubmitZip(null);
        onShowRecent();
      }} />}
  </>;
}

/** 补丁页「最近发版」页签内容。 */
export function ReleaseRecentTab({ release }: { release: ReleaseConnector }) {
  // 不出包、直接提交已有 zip 的入口；zip 校验由后端 read_rows 统一做
  const pickZip = async () => {
    try {
      const path = await pickFile({ title: "选择要提交的补丁包", extensions: ["zip"] });
      if (path) release.setSubmitZip(path);
    } catch (e) {
      errorToast("打开文件选择框", e);
    }
  };
  return release.envs && <ReleaseRecentPanel envs={release.envs} envId={release.recentEnv} onEnvChange={release.setRecentEnv}
    onPickZip={() => void pickZip()} />;
}
