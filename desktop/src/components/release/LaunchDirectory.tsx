import { lazy, Suspense } from "react";
import type { Launch } from "../../hooks/useLaunch";
import { Button } from "../ui/button";
import { Icon } from "../ui/icon";
import { LaunchTarget } from "./LaunchForm";

const Manager = lazy(() => import("../ftp/FtpTab").then(m => ({ default: m.FtpTab })));
export function LaunchDirectory({ launch, files, go }: { launch: Launch; files: boolean; go: (page: "directory" | "files" | "launch") => void }) {
  const { server, date } = launch;
  return <main className="la-history la-directory">
    <div className="rw-line">
      <button className="rw-link" onClick={() => go(files ? "directory" : "launch")}><Icon name="arrowLeft" />{files ? "返回上线目录" : "返回提交"}</button>
      {!files && <Button variant="outline" onClick={() => go("files")}><Icon name="columns" />文件管理</Button>}
    </div>
    <header><h2>{files ? "文件管理" : "上线目录"}</h2>
      {!files && <p>按提交日期汇总团队补丁，勾选后批量下载。</p>}</header>
    <LaunchTarget launch={launch} />
    {server && <Suspense fallback={<p>正在加载…</p>}><Manager server={server} files={files} policy={launch.policy}
      path={date ? server.root + "/" + date : ""} /></Suspense>}
  </main>;
}
