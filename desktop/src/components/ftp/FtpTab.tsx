import { useState } from "react";
import { Button } from "../ui/button";
import { Icon } from "../ui/icon";
import { InlineNotice } from "../ui/notice";
import { EmptyState } from "../ui/EmptyState";
import { DockRegion } from "../workspace/WorkbenchDock";
import { FtpPanes } from "./FtpPanes";
import { TransferList } from "./TransferList";
import { useFtpEvents, useFtpServers } from "../../hooks/useFtp";
import { releaseErrorText } from "../../lib/release";
import { openFtpSettings } from "../../lib/ftp";
import "../../ftp.css";

/** FTP 页：顶栏页签切换 FTP 环境，下面是本地 / 远程双栏和传输列表。 */
export function FtpTab() {
  const { data, error } = useFtpServers();
  // 页面访问过就常驻（只隐藏），在这里听传输事件，切到别的页进度也不丢
  useFtpEvents();
  const [active, setActive] = useState<string | null>(null);
  const servers = data?.servers ?? [];
  const server = servers.find((s) => s.id === active) ?? servers[0];
  return <DockRegion region="document"><div className="ftp-page">
    <div className="ftp-head"><h1>FTP</h1>
      {server && <nav className="ftp-envs" aria-label="FTP 环境">
        {servers.map((s) => <button key={s.id} type="button" aria-current={s.id === server.id ? "location" : undefined}
          onClick={() => setActive(s.id)}>{s.name}</button>)}
      </nav>}
      <span className="ftp-sp" />
      {servers.length > 0 && <Button variant="ghost" size="sm" onClick={openFtpSettings}><Icon name="settings" size={16} />管理 FTP</Button>}
    </div>
    <div className="ftp-body">
      {error && <InlineNotice variant="error">读取 FTP 配置失败：{releaseErrorText(error)}</InlineNotice>}
      {data && !server && <EmptyState icon="server" className="py-12"
        description="还没有 FTP 环境。先添加一个 FTP / FTPS / SFTP 服务器。"
        action={<Button onClick={openFtpSettings}><Icon name="plus" size={16} />添加 FTP</Button>} />}
      {data && server && <FtpPanes key={server.id} server={server} policy={data.conflict} />}
      <TransferList />
    </div>
  </div></DockRegion>;
}
