import { useRef, useState } from "react";
import { useOperations } from "../../lib/operations";
import { Button } from "../ui/button";
import { Icon } from "../ui/icon";
import { requestSettingsSection } from "../../lib/settingsJump";
import { pickFolder, pickFolderError } from "../../lib/folderPicker";
import { baseName } from "../../lib/workspace";

/**
 * 还没选工作区时的引导页：只通过系统文件夹选择器挑目录，不让用户手打路径。
 *
 * 手填路径的失败面太大（斜杠方向、大小写、目录不存在），而选择器至少要
 * 让用户看见真实存在的文件夹；失败原因仍然留在按钮下方，不靠几秒后消失的 toast。
 */
export function NoWorkspace({
  recents,
  onOpen,
}: {
  /** 最近打开过的工作区：新装机器没有，列表为空时不占空间。 */
  recents: string[];
  /** 打开失败时返回原因（页面同时也会 toast），成功返回 null。 */
  onOpen: (path: string) => Promise<string | null>;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const tasks = useOperations();
  const switching = busy || tasks.some((o) => o.key === "workspace.switch" && o.endedAt === undefined);

  const run = async (path: string) => {
    if (!path.trim() || lock.current || switching) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      setError(await onOpen(path));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  const choose = async () => {
    if (lock.current || switching) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      const path = await pickFolder({ title: "选择 NC 二开工程根目录" });
      // 取消选择不是错误：保持当前页面，等用户再决定。
      if (!path) return;
      setError(await onOpen(path));
    } catch (e) {
      setError(pickFolderError(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="wb-start">
      <div className="wb-start-content">
        <section className="wb-start-panel" aria-label="打开工作区">
          <span className="wb-start-mark" aria-hidden="true"><Icon name="folder" size={24} /></span>
          <h2>打开工作区</h2>
          <p>选择 NC 二开工程的根目录，开始浏览代码和项目资源。</p>
          <div className="wb-start-actions">
            <Button
              disabled={switching}
              isLoading={switching}
              loadingText="切换中"
              onClick={() => void choose()}
            >
              <Icon name="folder" size={16} />
              选择工程目录…
            </Button>
            <Button variant="outline" disabled={switching} onClick={() => {
              requestSettingsSection("NC 安装与检测");
              window.dispatchEvent(new CustomEvent("ncforge-navigate", { detail: "settings" }));
            }}>
              <Icon name="sliders" size={16} />配置 NC 环境
            </Button>
          </div>
          {error && <div id="wb-root-error" role="alert" className="wb-root-error">{error}</div>}
        </section>
        {recents.length > 0 && (
          <section className="wb-root-recent" aria-label="最近工作区">
            <h3 className="wb-empty-h">最近工作区</h3>
            {recents.map((p) => (
              <button key={p} type="button" className="wb-root-recent-item" title={p}
                disabled={switching} onClick={() => void run(p)}>
                <Icon name="folder" size={20} aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="wb-root-recent-name">{baseName(p)}</span>
                  <span className="wb-root-recent-path">{p}</span>
                </span>
                <Icon name="chevronRight" size={16} aria-hidden="true" />
              </button>
            ))}
          </section>
        )}
      </div>
    </div>
  );
}
