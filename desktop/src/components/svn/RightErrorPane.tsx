import { Icon } from "../ui/icon";
import { friendlySvnError, svnStatusLabel, type ChangeItem } from "../../lib/svn";

/** 取 BASE 版本失败时的右栏：保留文件条（仍能看历史），中间给失败原因与原地重试。
 *
 *  从 `RightPane` 拆出来是体量原因（那边顶到 300 行线）：这里只有显示，请求由父组件持有。 */
export function RightErrorPane({ file, error, fetching, onRetry, onShowLog }: {
  file: ChangeItem;
  error: string | null;
  fetching: boolean;
  onRetry: () => void;
  onShowLog: () => void;
}) {
  return (
    <section className="vc-main">
      <div className="vc-bar">
        <span className="vc-badge vc-badge-label" data-st="untracked" title={`SVN ${file.letter}`}>
          {svnStatusLabel[file.letter]}
        </span>
        <b>{file.rel.slice(file.rel.lastIndexOf("/") + 1)}</b>
        <span className="vc-sp" />
        <button type="button" className="vc-btn vc-btn-sm" onClick={onShowLog}>
          看历史
        </button>
      </div>
      <div style={{ padding: 12 }}>
        <div className="vc-alert" data-tone="warn">
          <Icon name="alert" size={16} />
          <span style={{ flex: 1 }}>{error ? friendlySvnError(error) : "拿不到这个文件的内容"}</span>
          {/* 失败多半是 svn 瞬时错（锁 / 网络 / 服务器忙）：留一个原地重试，
              否则用户只能去顶栏点「刷新」，把整份改动清单重扫一遍 */}
          <button type="button" className="vc-btn vc-btn-sm" disabled={fetching} onClick={onRetry}>
            {fetching ? "重试中…" : "重试"}
          </button>
        </div>
        {file.isDir && <div className="vc-hint" style={{ marginTop: 8 }}>目录没有可对比的内容，展开到具体文件再看。</div>}
      </div>
    </section>
  );
}
